package proxy

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// 内部统一请求格式（最小必要字段，够转发用）
type ChatMessage struct {
	Role       string          `json:"role"`
	Content    json.RawMessage `json:"content"` // string 或多段数组
	Name       string          `json:"name,omitempty"`
	ToolCalls  json.RawMessage `json:"tool_calls,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
}

// ToolAlias 记录展平后的函数名 ↔ 原始 Responses namespace 工具身份。
// Codex 0.177 把 MCP 工具装在 {"type":"namespace","name":"mcp__xxx","tools":[...]} 里，
// 向量潮汐 chat 上游只认标准 function 工具（2026-12-19 bisect：带 namespace 必 400）。
// 跨协议转发时展平成 NS__name 的 function，回程再按别名还原 name + namespace。
type ToolAlias struct {
	Namespace string
	Name      string
}

// UnifiedReq 从任意协议的请求解出的统一结构。
type UnifiedReq struct {
	Model     string
	Stream    bool
	System    string // 从 instructions / system 提取
	Msgs      []ChatMessage
	RawBody   []byte         // 原样保留，用于同协议透传
	Extra     map[string]any // 保留温度/最大 token 等
	Origin    string         // openai-chat | openai-responses | anthropic | gemini
	Tools     json.RawMessage
	MaxTokens int
	Temp      *float64
	ToolAlias map[string]ToolAlias // 展平函数名 → namespace 工具身份（仅 responses 来源）

	// ---- 中转保真字段（2026-12-18 对齐 MiniMax/向量潮汐官方标准）----
	// effort：Claude output_config.effort / Codex reasoning.effort / OpenAI reasoning_effort
	// MiniMax-M4 五档 low/medium/high/xhigh/max 是官方核心能力，跨协议不得丢。
	Effort string
	// AnthropicBeta：anthropic-beta 头（prompt cache / interleaved thinking 等特性开关）
	AnthropicBeta string
	// CacheTTL：system/messages 里的 cache_control（向量潮汐官方要求保留防 400）
	HasCacheControl bool
}

// ParseOpenAIChat 解析 /v1/chat/completions 请求体。
func ParseOpenAIChat(body []byte) (*UnifiedReq, error) {
	var in struct {
		Model     string          `json:"model"`
		Stream    bool            `json:"stream"`
		Messages  []ChatMessage   `json:"messages"`
		Tools     json.RawMessage `json:"tools"`
		MaxTokens int             `json:"max_tokens"`
		Temp      *float64        `json:"temperature"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fmt.Errorf("请求体不是合法 JSON: %w", err)
	}
	if in.Model == "" {
		return nil, errors.New("缺少 model 字段")
	}
	u := &UnifiedReq{Model: in.Model, Stream: in.Stream, RawBody: body, Origin: "openai-chat",
		Tools: in.Tools, MaxTokens: in.MaxTokens, Temp: in.Temp}
	for _, m := range in.Messages {
		if m.Role == "system" || m.Role == "developer" {
			var s string
			if json.Unmarshal(m.Content, &s) == nil {
				if u.System != "" {
					u.System += "\n"
				}
				u.System += s
				continue
			}
		}
		u.Msgs = append(u.Msgs, m)
	}
	return u, nil
}

// ParseResponses 解析 /v1/responses 请求体（Codex CLI 用这条）。
func ParseResponses(body []byte) (*UnifiedReq, error) {
	var in struct {
		Model        string          `json:"model"`
		Stream       bool            `json:"stream"`
		Instructions string          `json:"instructions"`
		Input        json.RawMessage `json:"input"`
		Tools        json.RawMessage `json:"tools"`
		MaxOutput    int             `json:"max_output_tokens"`
		Temp         *float64        `json:"temperature"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fmt.Errorf("请求体不是合法 JSON: %w", err)
	}
	if in.Model == "" {
		return nil, errors.New("缺少 model 字段")
	}
	u := &UnifiedReq{Model: in.Model, Stream: in.Stream, RawBody: body, Origin: "openai-responses",
		MaxTokens: in.MaxOutput, Temp: in.Temp, System: in.Instructions}
	// 工具展平：namespace 容器 → 顶层 function；非 function（web_search 等）剔除。
	u.Tools, u.ToolAlias = flattenResponsesTools(in.Tools)
	// Codex 把思考档放 reasoning.effort（MiniMax 官方 Codex 文档）
	var rr struct {
		Reasoning struct {
			Effort string `json:"effort"`
		} `json:"reasoning"`
	}
	if json.Unmarshal(body, &rr) == nil {
		u.Effort = rr.Reasoning.Effort
	}
	u.HasCacheControl = strings.Contains(string(body), "cache_control")

	// input 可能是字符串，也可能是 [{role, content:[{type:"input_text",text:"..."}]}]
	var s string
	if json.Unmarshal(in.Input, &s) == nil && s != "" {
		u.Msgs = append(u.Msgs, ChatMessage{Role: "user", Content: mustJSON(s)})
		return u, nil
	}
	var items []map[string]any
	if json.Unmarshal(in.Input, &items) == nil {
		// 连续的 function_call（助手的工具调用）合并成一条 assistant.tool_calls；
		// 不转它的话后面的 tool 结果（function_call_output）就没有对应的 tool_call id，
		// MiniMax 上游会报 2013 "tool result's tool id(...) not found"（2026-12-18 18号 实测）。
		var pendingCalls []any
		flushCalls := func() {
			if len(pendingCalls) == 0 {
				return
			}
			tc, _ := json.Marshal(pendingCalls)
			u.Msgs = append(u.Msgs, ChatMessage{Role: "assistant", Content: mustJSON(""), ToolCalls: tc})
			pendingCalls = nil
		}
		for _, it := range items {
			role, _ := it["role"].(string)
			tp, _ := it["type"].(string)
			if role == "" && tp == "function_call" {
				cid := anyToString(it["call_id"])
				if cid == "" {
					cid = anyToString(it["id"])
				}
				pendingCalls = append(pendingCalls, map[string]any{
					"id":   cid,
					"type": "function",
					"function": map[string]any{
						// 历史里的 function_call 可能带 namespace（Codex 0.177），
						// 模型看到的是展平名，这里还原成同一个展平名。
						"name":      flattenCallName(anyToString(it["namespace"]), anyToString(it["name"])),
						"arguments": anyToString(it["arguments"]),
					},
				})
				continue
			}
			flushCalls()
			if role == "" {
				// 可能是 function_call_output 等，作为 tool 结果传给上游
				if t, _ := it["type"].(string); t == "function_call_output" {
					u.Msgs = append(u.Msgs, ChatMessage{Role: "tool", Content: mustJSON(anyToString(it["output"])), ToolCallID: anyToString(it["call_id"])})
				}
				continue
			}
			u.Msgs = append(u.Msgs, ChatMessage{Role: role, Content: responsesContentToChat(it["content"])})
		}
		flushCalls()
	}
	return u, nil
}

// flattenCallName 把 Codex 的 (namespace, name) 组合成展平后的函数名。
func flattenCallName(ns, name string) string {
	if ns == "" {
		return name
	}
	return sanitizeToolName(strings.TrimRight(ns, "_") + "__" + strings.TrimLeft(name, "_"))
}

// sanitizeToolName 保证函数名符合 OpenAI/向量潮汐的命名约束（[A-Za-z0-9_-]，≤64）。
func sanitizeToolName(s string) string {
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := b.String()
	if len(out) > 64 {
		out = out[:64]
	}
	return out
}

// flattenResponsesTools 展开 Codex Responses 请求里的 namespace 工具容器，
// 剔除非 function 类型（web_search 等）——向量潮汐 chat 上游只认 function 工具，
// 收到 namespace / web_search 会回 400 VectorTide_invalid_request（2026-12-19 实测）。
func flattenResponsesTools(raw json.RawMessage) (json.RawMessage, map[string]ToolAlias) {
	if len(raw) == 0 || string(raw) == "null" {
		return raw, nil
	}
	var arr []map[string]any
	if json.Unmarshal(raw, &arr) != nil {
		return raw, nil
	}
	out := make([]any, 0, len(arr))
	alias := map[string]ToolAlias{}
	changed := false
	for _, t := range arr {
		tp, _ := t["type"].(string)
		if tp == "namespace" {
			ns, _ := t["name"].(string)
			inner, _ := t["tools"].([]any)
			for _, it := range inner {
				m, ok := it.(map[string]any)
				if !ok {
					continue
				}
				itp, _ := m["type"].(string)
				if itp != "" && itp != "function" {
					continue
				}
				name, _ := m["name"].(string)
				if name == "" {
					continue
				}
				flat := flattenCallName(ns, name)
				nt := map[string]any{"type": "function", "name": flat}
				if d, ok := m["description"]; ok {
					nt["description"] = d
				}
				if p, ok := m["parameters"]; ok {
					nt["parameters"] = p
				}
				if st, ok := m["strict"]; ok {
					nt["strict"] = st
				}
				alias[flat] = ToolAlias{Namespace: ns, Name: name}
				out = append(out, nt)
			}
			changed = true
			continue
		}
		if tp != "" && tp != "function" {
			changed = true // web_search 等非 function 工具上游不认，剔除
			continue
		}
		out = append(out, t)
	}
	if !changed {
		return raw, alias
	}
	b, err := json.Marshal(out)
	if err != nil {
		return raw, nil
	}
	return b, alias
}

func responsesContentToChat(v any) json.RawMessage {
	switch t := v.(type) {
	case string:
		return mustJSON(t)
	case []any:
		var b strings.Builder
		var segs []map[string]any
		for _, p := range t {
			pm, ok := p.(map[string]any)
			if !ok {
				continue
			}
			switch pm["type"] {
			case "input_text", "text", "output_text":
				if txt, ok := pm["text"].(string); ok {
					b.WriteString(txt)
				}
			case "input_image", "image_url":
				// 图片保真（统帅红线：跨协议不得丢模态）。
				// responses 的 input_image: {image_url} 或 {file_id}；chat 用 image_url.url
				var u string
				if iu, ok := pm["image_url"].(string); ok {
					u = iu
				} else if ium, ok := pm["image_url"].(map[string]any); ok {
					u, _ = ium["url"].(string)
				}
				if u != "" {
					segs = append(segs, map[string]any{"type": "image_url",
						"image_url": map[string]any{"url": u}})
				}
			}
		}
		if len(segs) > 0 {
			if b.Len() > 0 {
				segs = append([]map[string]any{{"type": "text", "text": b.String()}}, segs...)
			}
			return mustJSON(segs)
		}
		return mustJSON(b.String())
	}
	return mustJSON("")
}

// ParseAnthropic 解析 /v1/messages 请求体（Claude Code 用这条）。
func ParseAnthropic(body []byte) (*UnifiedReq, error) {
	var in struct {
		Model    string          `json:"model"`
		Stream   bool            `json:"stream"`
		System   json.RawMessage `json:"system"`
		Messages []struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		} `json:"messages"`
		Tools     json.RawMessage `json:"tools"`
		MaxTokens int             `json:"max_tokens"`
		Temp      *float64        `json:"temperature"`
	}
	if err := json.Unmarshal(body, &in); err != nil {
		return nil, fmt.Errorf("请求体不是合法 JSON: %w", err)
	}
	if in.Model == "" {
		return nil, errors.New("缺少 model 字段")
	}
	u := &UnifiedReq{Model: in.Model, Stream: in.Stream, RawBody: body, Origin: "anthropic",
		Tools: in.Tools, MaxTokens: in.MaxTokens, Temp: in.Temp}
	// Anthropic 新版把思考档放 output_config.effort（MiniMax 官方示例同款）
	var oc struct {
		Effort string `json:"effort"`
	}
	if json.Unmarshal(body, &oc) == nil {
		u.Effort = oc.Effort
	}
	u.HasCacheControl = strings.Contains(string(body), "cache_control")
	// system 可能是字符串或多段
	var s string
	if json.Unmarshal(in.System, &s) == nil {
		u.System = s
	} else {
		var parts []map[string]any
		if json.Unmarshal(in.System, &parts) == nil {
			var b strings.Builder
			for _, p := range parts {
				if txt, ok := p["text"].(string); ok {
					b.WriteString(txt)
				}
			}
			u.System = b.String()
		}
	}
	for _, m := range in.Messages {
		// tool_result（Claude 工具结果）→ OpenAI tool 消息。
		// 注意：一条 user 消息可能装多个 tool_result（Claude 并行工具调用），
		// 必须全部转出，漏一个上游就报 2013 "tool call result does not follow tool call"。
		var parts []map[string]any
		if json.Unmarshal(m.Content, &parts) == nil && len(parts) > 0 {
			results := 0
			var leftover []map[string]any
			for _, pr := range parts {
				if pr["type"] != "tool_result" {
					leftover = append(leftover, pr)
					continue
				}
				results++
				var txt string
				if c, ok := pr["content"].(string); ok {
					txt = c
				} else if arr, ok := pr["content"].([]any); ok {
					var b strings.Builder
					for _, seg := range arr {
						if sm, ok := seg.(map[string]any); ok {
							if t, ok := sm["text"].(string); ok {
								b.WriteString(t)
							}
						}
					}
					txt = b.String()
				}
				u.Msgs = append(u.Msgs, ChatMessage{Role: "tool", Content: mustJSON(txt),
					ToolCallID: anyToString(pr["tool_use_id"])})
			}
			if results > 0 && len(leftover) == 0 {
				continue // 纯工具结果消息，已全部转出
			}
			if results > 0 && len(leftover) > 0 {
				// 混合：工具结果已转出，剩下的文本另起一条
				u.Msgs = append(u.Msgs, ChatMessage{Role: m.Role, Content: mustJSON(anthropicTextOf(leftover))})
				continue
			}
		}
		// assistant 消息里的 tool_use 块 → OpenAI tool_calls
		if m.Role == "assistant" {
			if msg, ok := anthropicAssistantWithTools(m.Content); ok {
				u.Msgs = append(u.Msgs, msg)
				continue
			}
		}
		u.Msgs = append(u.Msgs, ChatMessage{Role: m.Role, Content: anthropicContentToChat(m.Content)})
	}
	return u, nil
}

// anthropicTextOf 从 parts 里抽文本拼串。
func anthropicTextOf(parts []map[string]any) string {
	var b strings.Builder
	for _, p := range parts {
		if t, ok := p["text"].(string); ok && p["type"] == "text" {
			b.WriteString(t)
		}
	}
	return b.String()
}

// anthropicAssistantWithTools 把带 tool_use 块的 assistant 消息转成 OpenAI tool_calls 形态。
func anthropicAssistantWithTools(v json.RawMessage) (ChatMessage, bool) {
	var parts []map[string]any
	if json.Unmarshal(v, &parts) != nil {
		return ChatMessage{}, false
	}
	var text strings.Builder
	var tcs []map[string]any
	for _, p := range parts {
		switch p["type"] {
		case "text":
			if t, ok := p["text"].(string); ok {
				text.WriteString(t)
			}
		case "tool_use":
			args, _ := json.Marshal(p["input"])
			tcs = append(tcs, map[string]any{
				"id": p["id"], "type": "function",
				"function": map[string]any{"name": p["name"], "arguments": string(args)},
			})
		}
	}
	if len(tcs) == 0 {
		return ChatMessage{}, false
	}
	return ChatMessage{Role: "assistant", Content: mustJSON(text.String()), ToolCalls: mustJSON(tcs)}, true
}

func anthropicContentToChat(v json.RawMessage) json.RawMessage {
	var s string
	if json.Unmarshal(v, &s) == nil {
		return mustJSON(s)
	}
	var parts []map[string]any
	if json.Unmarshal(v, &parts) == nil {
		var b strings.Builder
		var imgs []map[string]any
		for _, p := range parts {
			switch p["type"] {
			case "text":
				if txt, ok := p["text"].(string); ok {
					b.WriteString(txt)
				}
			case "image":
				imgs = append(imgs, p)
			}
		}
		if len(imgs) > 0 {
			var segs []map[string]any
			if b.Len() > 0 {
				segs = append(segs, map[string]any{"type": "text", "text": b.String()})
			}
			for _, im := range imgs {
				if src, ok := im["source"].(map[string]any); ok {
					segs = append(segs, map[string]any{
						"type":      "image_url",
						"image_url": map[string]any{"url": fmt.Sprintf("data:%s;base64,%s", anyToString(src["media_type"]), anyToString(src["data"]))},
					})
				}
			}
			return mustJSON(segs)
		}
		return mustJSON(b.String())
	}
	return mustJSON("")
}

// ToOpenAIChat 把统一请求按 OpenAI Chat 协议序列化（发往 openai-chat 上游）。
func (u *UnifiedReq) ToOpenAIChat(model string) ([]byte, error) {
	msgs := make([]ChatMessage, 0, len(u.Msgs)+1)
	if u.System != "" {
		msgs = append(msgs, ChatMessage{Role: "system", Content: mustJSON(u.System)})
	}
	msgs = append(msgs, u.Msgs...)
	body := map[string]any{"model": model, "messages": msgs}
	if u.Stream {
		body["stream"] = true
		body["stream_options"] = map[string]any{"include_usage": true}
	}
	if len(u.Tools) > 0 && string(u.Tools) != "null" {
		tools := u.Tools
		if u.Origin == "anthropic" {
			tools = convertToolsAnthropicToOpenAI(tools)
		}
		body["tools"] = tools
	}
	if u.MaxTokens > 0 {
		body["max_tokens"] = u.MaxTokens
	}
	if u.Temp != nil {
		body["temperature"] = *u.Temp
	}
	// effort 保真：跨协议转发时映射为 OpenAI reasoning_effort
	// （MiniMax-M4 五档 low/medium/high/xhigh/max，官方核心能力，不得丢）
	if u.Effort != "" {
		body["reasoning_effort"] = u.Effort
	}
	return json.Marshal(body)
}

// ToAnthropic 序列化为 Anthropic Messages 请求（发往 anthropic 上游）。
// OpenAI 形态的 messages（含 assistant.tool_calls / role=tool / image_url）转成
// Anthropic 的 content blocks（tool_use / tool_result / image），并合并连续 tool_result。
func (u *UnifiedReq) ToAnthropic(model string) ([]byte, error) {
	msgs := make([]map[string]any, 0, len(u.Msgs))
	var pendingTools []any
	flushTools := func() {
		if len(pendingTools) > 0 {
			msgs = append(msgs, map[string]any{"role": "user", "content": pendingTools})
			pendingTools = nil
		}
	}
	for _, m := range u.Msgs {
		if m.Role == "tool" {
			pendingTools = append(pendingTools, map[string]any{
				"type": "tool_result", "tool_use_id": m.ToolCallID, "content": contentTextOf(m.Content),
			})
			continue
		}
		flushTools()
		if m.Role == "assistant" {
			var blocks []any
			if txt := contentTextOf(m.Content); txt != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": txt})
			}
			if len(m.ToolCalls) > 0 && string(m.ToolCalls) != "null" {
				var tcs []struct {
					ID       string `json:"id"`
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				}
				if json.Unmarshal(m.ToolCalls, &tcs) == nil {
					for _, tc := range tcs {
						var input any = map[string]any{}
						if strings.TrimSpace(tc.Function.Arguments) != "" {
							var v any
							if json.Unmarshal([]byte(tc.Function.Arguments), &v) == nil {
								input = v
							}
						}
						blocks = append(blocks, map[string]any{
							"type": "tool_use", "id": tc.ID, "name": tc.Function.Name, "input": input,
						})
					}
				}
			}
			if len(blocks) == 0 {
				blocks = append(blocks, map[string]any{"type": "text", "text": ""})
			}
			msgs = append(msgs, map[string]any{"role": "assistant", "content": blocks})
			continue
		}
		msgs = append(msgs, map[string]any{"role": m.Role, "content": anthropicContentOf(m.Content)})
	}
	flushTools()
	body := map[string]any{
		"model":      model,
		"messages":   msgs,
		"max_tokens": defInt(u.MaxTokens, 8192),
	}
	if u.Stream {
		body["stream"] = true
	}
	if u.System != "" {
		body["system"] = u.System
	}
	if len(u.Tools) > 0 && string(u.Tools) != "null" {
		tools := u.Tools
		if u.Origin == "openai-chat" || u.Origin == "openai-responses" {
			tools = convertToolsOpenAIToAnthropic(tools)
		}
		body["tools"] = tools
	}
	if u.Temp != nil {
		body["temperature"] = *u.Temp
	}
	// effort 保真：Anthropic 新版 output_config.effort（MiniMax 官方示例同款）
	if u.Effort != "" {
		body["output_config"] = map[string]any{"effort": u.Effort}
	}
	return json.Marshal(body)
}

// ToResponses 序列化为 Responses 请求（发往 responses 上游）。
// OpenAI 形态的 messages（含 assistant.tool_calls / role=tool）转成 Responses 的
// input items（function_call / function_call_output / message）。
func (u *UnifiedReq) ToResponses(model string) ([]byte, error) {
	input := make([]map[string]any, 0, len(u.Msgs))
	for _, m := range u.Msgs {
		if m.Role == "tool" {
			input = append(input, map[string]any{
				"type": "function_call_output", "call_id": m.ToolCallID,
				"output": contentTextOf(m.Content),
			})
			continue
		}
		if m.Role == "assistant" {
			if txt := contentTextOf(m.Content); txt != "" {
				input = append(input, map[string]any{
					"type": "message", "role": "assistant",
					"content": []any{map[string]any{"type": "output_text", "text": txt}},
				})
			}
			if len(m.ToolCalls) > 0 && string(m.ToolCalls) != "null" {
				var tcs []struct {
					ID       string `json:"id"`
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				}
				if json.Unmarshal(m.ToolCalls, &tcs) == nil {
					for i, tc := range tcs {
						id := tc.ID
						if id == "" {
							id = fmt.Sprintf("call_hub_%d", i)
						}
						input = append(input, map[string]any{
							"type": "function_call", "id": id, "call_id": id,
							"name": tc.Function.Name, "arguments": tc.Function.Arguments,
						})
					}
				}
			}
			continue
		}
		// user / system?（system 已提走）—— 多模态保真：image_url → input_image
		input = append(input, map[string]any{"role": m.Role, "content": responsesContentOf(m.Content)})
	}
	body := map[string]any{"model": model, "input": input}
	if u.System != "" {
		body["instructions"] = u.System
	}
	if u.Stream {
		body["stream"] = true
	}
	if u.MaxTokens > 0 {
		body["max_output_tokens"] = u.MaxTokens
	}
	if u.Temp != nil {
		body["temperature"] = *u.Temp
	}
	if len(u.Tools) > 0 && string(u.Tools) != "null" {
		body["tools"] = convertToolsToResponses(u.Tools)
	}
	// effort 保真：Responses 协议 reasoning.effort
	if u.Effort != "" {
		body["reasoning"] = map[string]any{"effort": u.Effort}
	}
	return json.Marshal(body)
}

// contentTextOf 从 ChatMessage.Content（JSON string 或多段数组）里抽纯文本。
func contentTextOf(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var segs []map[string]any
	if json.Unmarshal(raw, &segs) == nil {
		var b strings.Builder
		for _, sg := range segs {
			if t, ok := sg["text"].(string); ok {
				b.WriteString(t)
			}
		}
		return b.String()
	}
	return ""
}

// anthropicContentOf 把 ChatMessage.Content 转成 Anthropic 的 content（string 或 blocks）。
// image_url(data:URL 或 http URL) → anthropic image block。
func anthropicContentOf(raw json.RawMessage) any {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var segs []map[string]any
	if json.Unmarshal(raw, &segs) != nil {
		return ""
	}
	out := make([]any, 0, len(segs))
	for _, sg := range segs {
		switch sg["type"] {
		case "text":
			if t, ok := sg["text"].(string); ok {
				out = append(out, map[string]any{"type": "text", "text": t})
			}
		case "image_url":
			u2, _ := sg["image_url"].(string)
			if ium, ok := sg["image_url"].(map[string]any); ok {
				u2, _ = ium["url"].(string)
			}
			if u2 == "" {
				continue
			}
			if strings.HasPrefix(u2, "data:") {
				meta := u2[5:]
				if ci := strings.Index(meta, ","); ci > 0 {
					out = append(out, map[string]any{"type": "image",
						"source": map[string]any{"type": "base64", "media_type": meta[:ci], "data": meta[ci+1:]}})
				}
			} else {
				out = append(out, map[string]any{"type": "image",
					"source": map[string]any{"type": "url", "url": u2}})
			}
		}
	}
	if len(out) == 0 {
		return ""
	}
	return out
}

// responsesContentOf 把 ChatMessage.Content 转成 Responses 的 content（string 或 parts）。
// image_url → input_image。
func responsesContentOf(raw json.RawMessage) any {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var segs []map[string]any
	if json.Unmarshal(raw, &segs) != nil {
		return ""
	}
	items := make([]any, 0, len(segs))
	for _, sg := range segs {
		switch sg["type"] {
		case "text":
			if t, ok := sg["text"].(string); ok {
				items = append(items, map[string]any{"type": "input_text", "text": t})
			}
		case "image_url":
			u2 := ""
			if ium, ok := sg["image_url"].(map[string]any); ok {
				u2, _ = ium["url"].(string)
			} else if u2s, ok := sg["image_url"].(string); ok {
				u2 = u2s
			}
			if u2 != "" {
				items = append(items, map[string]any{"type": "input_image", "image_url": u2})
			}
		}
	}
	if len(items) == 0 {
		return ""
	}
	return items
}

// convertToolsAnthropicToOpenAI 把 Claude 扁平工具转 OpenAI 嵌套格式。
// Claude: {"name","description","input_schema"} → OpenAI: {"type":"function","function":{...parameters}}
func convertToolsAnthropicToOpenAI(raw json.RawMessage) json.RawMessage {
	var arr []map[string]any
	if json.Unmarshal(raw, &arr) != nil {
		return raw
	}
	out := make([]any, 0, len(arr))
	for _, t := range arr {
		if _, ok := t["input_schema"]; ok {
			out = append(out, map[string]any{"type": "function", "function": map[string]any{
				"name": t["name"], "description": t["description"], "parameters": t["input_schema"],
			}})
		} else {
			out = append(out, t) // 已是 OpenAI 形态
		}
	}
	return mustJSON(out)
}

// convertToolsOpenAIToAnthropic 把 OpenAI 工具转 Claude 扁平格式。
// 兼容嵌套 {"type":"function","function":{...}} 与扁平 {"type":"function","name":...}。
func convertToolsOpenAIToAnthropic(raw json.RawMessage) json.RawMessage {
	var arr []map[string]any
	if json.Unmarshal(raw, &arr) != nil {
		return raw
	}
	out := make([]any, 0, len(arr))
	for _, t := range arr {
		if fn, ok := t["function"].(map[string]any); ok {
			out = append(out, map[string]any{
				"name": fn["name"], "description": fn["description"], "input_schema": fn["parameters"],
			})
		} else if t["name"] != nil && t["input_schema"] == nil {
			out = append(out, map[string]any{
				"name": t["name"], "description": t["description"], "input_schema": t["parameters"],
			})
		} else {
			out = append(out, t)
		}
	}
	return mustJSON(out)
}

// convertToolsToResponses 把 OpenAI（嵌套/扁平）或 Anthropic 工具转成 Responses 的扁平 function 工具。
func convertToolsToResponses(raw json.RawMessage) json.RawMessage {
	var arr []map[string]any
	if json.Unmarshal(raw, &arr) != nil {
		return raw
	}
	out := make([]any, 0, len(arr))
	for _, t := range arr {
		if fn, ok := t["function"].(map[string]any); ok {
			nt := map[string]any{"type": "function", "name": fn["name"], "parameters": fn["parameters"]}
			if d, ok := fn["description"]; ok {
				nt["description"] = d
			}
			out = append(out, nt)
			continue
		}
		if t["input_schema"] != nil {
			nt := map[string]any{"type": "function", "name": t["name"], "parameters": t["input_schema"]}
			if d, ok := t["description"]; ok {
				nt["description"] = d
			}
			out = append(out, nt)
			continue
		}
		out = append(out, t)
	}
	return mustJSON(out)
}

// ---------------- 上游调用 ----------------

// UpstreamError 上游返回的错误。
type UpstreamError struct {
	Status int
	Body   string
}

func (e *UpstreamError) Error() string {
	return fmt.Sprintf("上游 HTTP %d: %s", e.Status, trunc(e.Body, 300))
}

var httpClient = &http.Client{
	Timeout: 0, // 由 ctx 控制
	Transport: &http.Transport{
		MaxIdleConns:        50,
		MaxIdleConnsPerHost: 10,
		IdleConnTimeout:     90 * time.Second,
		// 跨协议请求会降级成非流式：上游要等整段推理/回答生成完才回响应头。
		// high effort 长回答可达 2-3 分钟，原 120s 会把整轮掐成 502
		// （2026-12-20 19:14 起实测 9 次 http2: timeout awaiting response headers）。
		// 放宽到 10 分钟，真正卡死的仍由上层 30 分钟 ctx 兜底。
		ResponseHeaderTimeout: 10 * time.Minute,
	},
}

// Do 发起上游请求，返回原始响应（调用方负责 Close）。
func Do(req *http.Request) (*http.Response, error) {
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		return nil, &UpstreamError{Status: resp.StatusCode, Body: string(b)}
	}
	return resp, nil
}

// ---------------- 响应转换 ----------------

// OpenAI 非流式响应 → 统一结构
type UnifiedResp struct {
	Text         string
	PromptTk     int
	CompletionTk int
	FinishReason string
	Raw          []byte
	ToolCalls    json.RawMessage
	ToolAlias    map[string]ToolAlias // 展平函数名 → 原始 namespace 工具身份
}

func ParseOpenAIResp(body []byte) (*UnifiedResp, error) {
	var r struct {
		Choices []struct {
			Message struct {
				Content   json.RawMessage `json:"content"`
				ToolCalls json.RawMessage `json:"tool_calls"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
		Usage struct {
			PromptTokens     int `json:"prompt_tokens"`
			CompletionTokens int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	u := &UnifiedResp{Raw: body, PromptTk: r.Usage.PromptTokens, CompletionTk: r.Usage.CompletionTokens}
	if len(r.Choices) > 0 {
		var s string
		json.Unmarshal(r.Choices[0].Message.Content, &s)
		u.Text = s
		u.FinishReason = r.Choices[0].FinishReason
		u.ToolCalls = r.Choices[0].Message.ToolCalls
	}
	return u, nil
}

// ParseResponsesResp 解析 Responses API 的非流式响应（output[] / usage）。
func ParseResponsesResp(body []byte) (*UnifiedResp, error) {
	var r struct {
		Output []struct {
			Type      string          `json:"type"`
			Content   json.RawMessage `json:"content"`
			ID        string          `json:"id"`
			CallID    string          `json:"call_id"`
			Name      string          `json:"name"`
			Namespace string          `json:"namespace"`
			Arguments string          `json:"arguments"`
		} `json:"output"`
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	u := &UnifiedResp{Raw: body, PromptTk: r.Usage.InputTokens, CompletionTk: r.Usage.OutputTokens}
	var b strings.Builder
	var tcs []map[string]any
	for _, it := range r.Output {
		switch it.Type {
		case "message":
			var parts []map[string]any
			if json.Unmarshal(it.Content, &parts) == nil {
				for _, p := range parts {
					if t, ok := p["text"].(string); ok && (p["type"] == "output_text" || p["type"] == "text") {
						b.WriteString(t)
					}
				}
			}
		case "function_call":
			id := it.CallID
			if id == "" {
				id = it.ID
			}
			name := it.Name
			if it.Namespace != "" {
				name = flattenCallName(it.Namespace, it.Name)
			}
			tcs = append(tcs, map[string]any{
				"id": id, "type": "function",
				"function": map[string]any{"name": name, "arguments": it.Arguments},
			})
		}
	}
	u.Text = b.String()
	if len(tcs) > 0 {
		u.ToolCalls = mustJSON(tcs)
		u.FinishReason = "tool_calls"
	} else if r.Status == "incomplete" {
		u.FinishReason = "length"
	} else {
		u.FinishReason = "stop"
	}
	return u, nil
}

// ParseAnthropicResp 解析 Anthropic Messages 非流式响应（text + tool_use 块）。
func ParseAnthropicResp(body []byte) (*UnifiedResp, error) {
	var r struct {
		Content []struct {
			Type  string          `json:"type"`
			Text  string          `json:"text"`
			ID    string          `json:"id"`
			Name  string          `json:"name"`
			Input json.RawMessage `json:"input"`
		} `json:"content"`
		StopReason string `json:"stop_reason"`
		Usage      struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	u := &UnifiedResp{PromptTk: r.Usage.InputTokens, CompletionTk: r.Usage.OutputTokens, Raw: body}
	var b strings.Builder
	var tcs []map[string]any
	for _, c := range r.Content {
		switch c.Type {
		case "text":
			b.WriteString(c.Text)
		case "tool_use":
			args := strings.TrimSpace(string(c.Input))
			if args == "" {
				args = "{}"
			}
			tcs = append(tcs, map[string]any{
				"id": c.ID, "type": "function",
				"function": map[string]any{"name": c.Name, "arguments": args},
			})
		}
	}
	u.Text = b.String()
	if len(tcs) > 0 {
		u.ToolCalls = mustJSON(tcs)
	}
	switch r.StopReason {
	case "end_turn":
		u.FinishReason = "stop"
	case "max_tokens":
		u.FinishReason = "length"
	case "tool_use":
		u.FinishReason = "tool_calls"
	default:
		u.FinishReason = r.StopReason
	}
	return u, nil
}

// BuildOpenAIChatResp 用统一结构生成 OpenAI Chat 响应。
func BuildOpenAIChatResp(u *UnifiedResp, model string) []byte {
	msg := map[string]any{"role": "assistant", "content": u.Text}
	if len(u.ToolCalls) > 0 && string(u.ToolCalls) != "null" {
		msg["tool_calls"] = u.ToolCalls
	}
	body := map[string]any{
		"id": "chatcmpl-hub", "object": "chat.completion", "created": time.Now().Unix(),
		"model":   model,
		"choices": []any{map[string]any{"index": 0, "message": msg, "finish_reason": defStr(u.FinishReason, "stop")}},
		"usage": map[string]any{"prompt_tokens": u.PromptTk, "completion_tokens": u.CompletionTk,
			"total_tokens": u.PromptTk + u.CompletionTk},
	}
	b, _ := json.Marshal(body)
	return b
}

// BuildAnthropicResp 生成 Anthropic Messages 响应。
// tool_calls → tool_use 块（Claude 客户端靠它驱动工具循环，不能丢）。
func BuildAnthropicResp(u *UnifiedResp, model string) []byte {
	content := []any{}
	if u.Text != "" {
		content = append(content, map[string]any{"type": "text", "text": u.Text})
	}
	if len(u.ToolCalls) > 0 && string(u.ToolCalls) != "null" {
		var tcs []struct {
			ID       string `json:"id"`
			Type     string `json:"type"`
			Function struct {
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"function"`
		}
		if json.Unmarshal(u.ToolCalls, &tcs) == nil {
			for _, tc := range tcs {
				var args map[string]any
				_ = json.Unmarshal([]byte(tc.Function.Arguments), &args)
				if args == nil {
					args = map[string]any{}
				}
				content = append(content, map[string]any{
					"type": "tool_use", "id": tc.ID, "name": tc.Function.Name, "input": args,
				})
			}
		}
	}
	if len(content) == 0 {
		content = append(content, map[string]any{"type": "text", "text": ""})
	}
	stop := anthropicStop(u.FinishReason)
	if len(u.ToolCalls) > 0 && string(u.ToolCalls) != "null" {
		stop = "tool_use"
	}
	body := map[string]any{
		"id": "msg_hub", "type": "message", "role": "assistant",
		"model":       model,
		"content":     content,
		"stop_reason": stop,
		"usage":       map[string]any{"input_tokens": u.PromptTk, "output_tokens": u.CompletionTk},
	}
	b, _ := json.Marshal(body)
	return b
}

func anthropicStop(r string) string {
	switch r {
	case "length":
		return "max_tokens"
	case "tool_calls":
		return "tool_use"
	}
	return "end_turn"
}

// BuildResponsesResp 生成 Responses API 响应。
func BuildResponsesResp(u *UnifiedResp, model string) []byte {
	out := []any{map[string]any{
		"type": "message", "role": "assistant", "id": "msg_hub",
		"content": []any{map[string]any{"type": "output_text", "text": u.Text, "annotations": []any{}}},
	}}
	out = append(out, responsesToolItems(u)...)
	body := map[string]any{
		"id": "resp_hub", "object": "response", "created_at": time.Now().Unix(),
		"model": model, "status": "completed",
		"output": out,
		"usage": map[string]any{"input_tokens": u.PromptTk, "output_tokens": u.CompletionTk,
			"total_tokens": u.PromptTk + u.CompletionTk},
	}
	b, _ := json.Marshal(body)
	return b
}

// responsesToolItems 把统一的 OpenAI tool_calls 转成 Responses 的 function_call 输出项，
// 并按 ToolAlias 还原 namespace / name（Codex 按 (name, namespace) 匹配执行器）。
func responsesToolItems(u *UnifiedResp) []any {
	if len(u.ToolCalls) == 0 || string(u.ToolCalls) == "null" {
		return nil
	}
	var raw []struct {
		ID       string `json:"id"`
		Type     string `json:"type"`
		Function struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function"`
	}
	if json.Unmarshal(u.ToolCalls, &raw) != nil {
		return nil
	}
	out := make([]any, 0, len(raw))
	for i, tc := range raw {
		id := tc.ID
		if id == "" {
			id = "call_hub_" + fmt.Sprint(i)
		}
		name, ns := tc.Function.Name, ""
		if a, ok := u.ToolAlias[name]; ok {
			name, ns = a.Name, a.Namespace
		}
		item := map[string]any{
			"type": "function_call", "id": id, "call_id": id,
			"name": name, "arguments": tc.Function.Arguments, "status": "completed",
		}
		if ns != "" {
			item["namespace"] = ns
		}
		out = append(out, item)
	}
	return out
}

// ---------------- SSE 流式 ----------------

// SSEReader 解析上游 SSE 行流。
type SSEReader struct {
	sc *bufio.Scanner
}

func NewSSEReader(r io.Reader) *SSEReader {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	sc.Split(bufio.ScanLines)
	return &SSEReader{sc: sc}
}

// Err 返回扫描过程中遇到的读错误（例如上游连接中途断开导致的 unexpected EOF）。
// Next() 返回 ok=false 时调用方必须检查这里，否则会把「流被截断」误当成「正常结束」。
func (s *SSEReader) Err() error {
	return s.sc.Err()
}

// Next 返回 (event, data)；data 为空表示注释/空行。
func (s *SSEReader) Next() (event, data string, ok bool) {
	for s.sc.Scan() {
		line := strings.TrimRight(s.sc.Text(), "\r")
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "event:") {
			event = strings.TrimSpace(line[6:])
			continue
		}
		if strings.HasPrefix(line, "data:") {
			data = strings.TrimSpace(line[5:])
			return event, data, true
		}
	}
	return "", "", false
}

// ---------------- 小工具 ----------------

func mustJSON(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func anyToString(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	b, _ := json.Marshal(v)
	return string(b)
}

func defInt(v, d int) int {
	if v > 0 {
		return v
	}
	return d
}

func defStr(v, d string) string {
	if v != "" {
		return v
	}
	return d
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// CopyHeader 复制必要头。
func CopyHeader(dst, src http.Header, keys ...string) {
	for _, k := range keys {
		if v := src.Get(k); v != "" {
			dst.Set(k, v)
		}
	}
}

// IsEventStream 判断响应是否 SSE。
func IsEventStream(h http.Header) bool {
	return strings.Contains(strings.ToLower(h.Get("Content-Type")), "text/event-stream")
}

var _ = bytes.MinRead

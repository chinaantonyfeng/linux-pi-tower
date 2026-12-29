package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// writeUpstreamClientError 把上游 4xx 错误透传给客户端。
// 尽量保留上游错误语义；客户端是 anthropic 时包成 Anthropic 错误结构，
// 保证 Claude Code 能显示真实原因而不是笼统的 502。
func writeUpstreamClientError(w http.ResponseWriter, origin string, ue *UpstreamError) {
	status := ue.Status
	if status < 400 || status > 599 {
		status = 502
	}
	raw := strings.TrimSpace(ue.Body)
	msg := raw
	var m struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal([]byte(raw), &m) == nil {
		if m.Error.Message != "" {
			msg = m.Error.Message
		} else if m.Message != "" {
			msg = m.Message
		}
	}
	if msg == "" {
		msg = fmt.Sprintf("上游 HTTP %d", status)
	}
	if len(msg) > 2000 {
		msg = msg[:2000]
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if origin == ProtoAnthropic {
		typ := "invalid_request_error"
		switch status {
		case 401, 403:
			typ = "authentication_error"
		case 404:
			typ = "not_found_error"
		case 413:
			typ = "request_too_large"
		}
		b, _ := json.Marshal(map[string]any{"type": "error", "error": map[string]any{"type": typ, "message": msg}})
		w.Write(b)
		return
	}
	b, _ := json.Marshal(map[string]any{"error": map[string]any{
		"message": msg, "type": "upstream_client_error", "code": status,
	}})
	w.Write(b)
}

// chatSSEChunk 上游 openai-chat 流式块。
type chatSSEChunk struct {
	Choices []struct {
		Delta *struct {
			Content   string `json:"content"`
			ToolCalls []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

// sseSink 带「首包前缓冲」的 SSE 输出器：
// 在 commit() 之前只缓冲不写出，空响应时可以整体丢弃再重试/failover。
type sseSink struct {
	w       http.ResponseWriter
	fl      http.Flusher
	started bool
	buf     []string
}

func newSSESink(w http.ResponseWriter) *sseSink {
	fl, _ := w.(http.Flusher)
	return &sseSink{w: w, fl: fl}
}

func (s *sseSink) emit(ev, data string) {
	var line string
	if ev != "" {
		line = "event: " + ev + "\ndata: " + data + "\n\n"
	} else {
		line = "data: " + data + "\n\n"
	}
	if s.started {
		s.w.Write([]byte(line))
		if s.fl != nil {
			s.fl.Flush()
		}
		return
	}
	s.buf = append(s.buf, line)
}

func (s *sseSink) commit() {
	if s.started {
		return
	}
	s.started = true
	s.w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	s.w.Header().Set("Cache-Control", "no-cache")
	s.w.WriteHeader(200)
	for _, x := range s.buf {
		s.w.Write([]byte(x))
	}
	s.buf = s.buf[:0]
	if s.fl != nil {
		s.fl.Flush()
	}
}

func (s *sseSink) flush() {
	if s.fl != nil {
		s.fl.Flush()
	}
}

// streamTranslator 把上游 chat 增量翻译成目标协议 SSE。
type streamTranslator interface {
	textDelta(s string)
	toolDelta(index int, id, name, args string)
	finish(reason string, promptTk, compTk int)
	// fail 在上游流中途断开时发给下游一个明确的错误事件，
	// 而不是伪造一个「正常结束」让调用方以为回答已经完整。
	fail(message string)
}

// ---------- Anthropic Messages 流式 ----------

type anthropicToolBlock struct {
	idx  int
	id   string
	name string
}

type anthropicStream struct {
	sink      *sseSink
	nextIdx   int
	textIdx   int // -1 未开
	tools     map[int]*anthropicToolBlock
	toolOrder []int
}

func newAnthropicStream(sink *sseSink, model string) *anthropicStream {
	t := &anthropicStream{sink: sink, textIdx: -1, tools: map[int]*anthropicToolBlock{}}
	sink.emit("message_start", mustJSONStr(map[string]any{"type": "message_start", "message": map[string]any{
		"id": "msg_hub", "type": "message", "role": "assistant", "model": model,
		"content": []any{}, "stop_reason": nil,
		"usage": map[string]any{"input_tokens": 0, "output_tokens": 0}}}))
	return t
}

func (t *anthropicStream) textDelta(s string) {
	if s == "" {
		return
	}
	if t.textIdx < 0 {
		t.textIdx = t.nextIdx
		t.nextIdx++
		t.sink.emit("content_block_start", mustJSONStr(map[string]any{
			"type": "content_block_start", "index": t.textIdx,
			"content_block": map[string]any{"type": "text", "text": ""},
		}))
	}
	t.sink.emit("content_block_delta", mustJSONStr(map[string]any{
		"type": "content_block_delta", "index": t.textIdx,
		"delta": map[string]any{"type": "text_delta", "text": s},
	}))
}

func (t *anthropicStream) toolDelta(index int, id, name, args string) {
	if id == "" && name == "" && args == "" {
		return
	}
	tb := t.tools[index]
	if tb == nil {
		if t.textIdx >= 0 {
			t.sink.emit("content_block_stop", mustJSONStr(map[string]any{
				"type": "content_block_stop", "index": t.textIdx}))
			t.textIdx = -1
		}
		if id == "" {
			id = fmt.Sprintf("call_hub_%d", index)
		}
		tb = &anthropicToolBlock{idx: t.nextIdx, id: id, name: name}
		t.nextIdx++
		t.tools[index] = tb
		t.toolOrder = append(t.toolOrder, index)
		t.sink.emit("content_block_start", mustJSONStr(map[string]any{
			"type": "content_block_start", "index": tb.idx,
			"content_block": map[string]any{"type": "tool_use", "id": tb.id, "name": tb.name, "input": map[string]any{}},
		}))
	}
	if args != "" {
		t.sink.emit("content_block_delta", mustJSONStr(map[string]any{
			"type": "content_block_delta", "index": tb.idx,
			"delta": map[string]any{"type": "input_json_delta", "partial_json": args},
		}))
	}
}

func (t *anthropicStream) finish(reason string, p, c int) {
	if t.textIdx >= 0 {
		t.sink.emit("content_block_stop", mustJSONStr(map[string]any{
			"type": "content_block_stop", "index": t.textIdx}))
		t.textIdx = -1
	}
	for _, k := range t.toolOrder {
		t.sink.emit("content_block_stop", mustJSONStr(map[string]any{
			"type": "content_block_stop", "index": t.tools[k].idx}))
	}
	stop := anthropicStop(reason)
	if len(t.toolOrder) > 0 {
		stop = "tool_use"
	}
	t.sink.emit("message_delta", mustJSONStr(map[string]any{
		"type": "message_delta", "delta": map[string]any{"stop_reason": stop},
		"usage": map[string]any{"output_tokens": c, "input_tokens": p}}))
	t.sink.emit("message_stop", mustJSONStr(map[string]any{"type": "message_stop"}))
}

// fail 向上游流中途断开时发给客户端一个 Anthropic error 事件。
// 不伪造 message_stop：客户端（Claude Code）看到 error 会重试/报错，
// 而不是把半截回答当成完整答复继续下一步。
func (t *anthropicStream) fail(message string) {
	t.sink.commit()
	t.sink.emit("error", mustJSONStr(map[string]any{
		"type":  "error",
		"error": map[string]any{"type": "api_error", "message": message},
	}))
}

// ---------- OpenAI Responses 流式（Codex） ----------

type responsesToolAcc struct {
	id   string
	name string
	args string
}

type responsesStream struct {
	sink      *sseSink
	model     string
	alias     map[string]ToolAlias
	text      strings.Builder
	tools     map[int]*responsesToolAcc
	toolOrder []int
}

func newResponsesStream(sink *sseSink, model string, alias map[string]ToolAlias) *responsesStream {
	t := &responsesStream{sink: sink, model: model, alias: alias, tools: map[int]*responsesToolAcc{}}
	sink.emit("response.created", mustJSONStr(map[string]any{
		"type": "response.created", "response": map[string]any{
			"id": "resp_hub", "object": "response", "status": "in_progress", "model": model, "output": []any{}}}))
	sink.emit("response.output_item.added", mustJSONStr(map[string]any{
		"type": "response.output_item.added", "output_index": 0,
		"item": map[string]any{"type": "message", "id": "msg_hub", "role": "assistant",
			"status": "in_progress", "content": []any{}}}))
	sink.emit("response.content_part.added", mustJSONStr(map[string]any{
		"type": "response.content_part.added", "item_id": "msg_hub", "output_index": 0, "content_index": 0,
		"part": map[string]any{"type": "output_text", "text": "", "annotations": []any{}}}))
	return t
}

func (t *responsesStream) textDelta(s string) {
	if s == "" {
		return
	}
	t.text.WriteString(s)
	t.sink.emit("response.output_text.delta", mustJSONStr(map[string]any{
		"type": "response.output_text.delta", "item_id": "msg_hub",
		"output_index": 0, "content_index": 0, "delta": s}))
}

func (t *responsesStream) toolDelta(index int, id, name, args string) {
	a := t.tools[index]
	if a == nil {
		a = &responsesToolAcc{}
		t.tools[index] = a
		t.toolOrder = append(t.toolOrder, index)
	}
	if id != "" {
		a.id = id
	}
	if name != "" {
		a.name = name
	}
	a.args += args
}

func (t *responsesStream) finish(reason string, p, c int) {
	text := t.text.String()
	t.sink.emit("response.output_text.done", mustJSONStr(map[string]any{
		"type": "response.output_text.done", "item_id": "msg_hub",
		"output_index": 0, "content_index": 0, "text": text}))
	t.sink.emit("response.output_item.done", mustJSONStr(map[string]any{
		"type": "response.output_item.done", "output_index": 0,
		"item": map[string]any{"type": "message", "id": "msg_hub", "role": "assistant", "status": "completed",
			"content": []any{map[string]any{"type": "output_text", "text": text, "annotations": []any{}}}}}))
	outItems := []any{map[string]any{
		"type": "message", "id": "msg_hub", "role": "assistant", "status": "completed",
		"content": []any{map[string]any{"type": "output_text", "text": text, "annotations": []any{}}},
	}}
	for i2, k := range t.toolOrder {
		a := t.tools[k]
		id := a.id
		if id == "" {
			id = fmt.Sprintf("call_hub_%d", i2)
		}
		name, ns := a.name, ""
		if x, ok := t.alias[name]; ok {
			name, ns = x.Name, x.Namespace
		}
		item := map[string]any{
			"type": "function_call", "id": id, "call_id": id,
			"name": name, "arguments": a.args, "status": "completed",
		}
		if ns != "" {
			item["namespace"] = ns
		}
		t.sink.emit("response.output_item.added", mustJSONStr(map[string]any{
			"type": "response.output_item.added", "output_index": i2 + 1, "item": item}))
		t.sink.emit("response.output_item.done", mustJSONStr(map[string]any{
			"type": "response.output_item.done", "output_index": i2 + 1, "item": item}))
		outItems = append(outItems, item)
	}
	t.sink.emit("response.completed", mustJSONStr(map[string]any{
		"type": "response.completed", "response": map[string]any{
			"id": "resp_hub", "object": "response", "status": "completed", "model": t.model,
			"usage":  map[string]any{"input_tokens": p, "output_tokens": c, "total_tokens": p + c},
			"output": outItems}}))
}

// fail 向上游流中途断开时发给客户端一个 Responses error 事件。
func (t *responsesStream) fail(message string) {
	t.sink.commit()
	t.sink.emit("error", mustJSONStr(map[string]any{"type": "error", "message": message}))
}

// writeStreamErrorFrame 在同协议 SSE 已透传到客户端、上游却中途断开时，
// 补一帧协议内错误事件：客户端由此知道这条流是被截断的，而不是把半截回答
// 当成完整答复继续下一步。
func writeStreamErrorFrame(w io.Writer, origin string, msg string) {
	msg = strings.ReplaceAll(msg, "\n", " ")
	switch origin {
	case ProtoAnthropic:
		io.WriteString(w, "event: error\ndata: "+mustJSONStr(map[string]any{
			"type": "error", "error": map[string]any{"type": "api_error", "message": msg},
		})+"\n\n")
	case ProtoResponses:
		io.WriteString(w, "event: error\ndata: "+mustJSONStr(map[string]any{"type": "error", "message": msg})+"\n\n")
	default:
		io.WriteString(w, "data: "+mustJSONStr(map[string]any{
			"error": map[string]any{"type": "upstream_stream_error", "message": msg},
		})+"\n\n")
	}
}

// relayChatStream 跨协议真流式：上游 openai-chat SSE → 下游 anthropic / responses SSE。
// 在收到第一段正文或工具调用之前不向客户端写任何字节；整条流都为空
// （18号事故那类 HTTP 200 空壳）时重试一次，仍为空则返回错误交给 failover / 502。
func (h *Handler) relayChatStream(w http.ResponseWriter, resp *http.Response, req *http.Request,
	origin string, uni *UnifiedReq, rf ModelRef, agentID int64, start time.Time) error {

	if origin != ProtoAnthropic && origin != ProtoResponses {
		return fmt.Errorf("不支持的流式转换组合: %s → %s", ProtoChat, origin)
	}

	// 上游没按 SSE 回（极少见）：退回非流式转换后合成 SSE
	nonStream := func(r *http.Response) error {
		raw, rerr := io.ReadAll(io.LimitReader(r.Body, 32<<20))
		r.Body.Close()
		if rerr != nil {
			return rerr
		}
		u, cerr := ParseOpenAIResp(raw)
		if cerr != nil {
			return cerr
		}
		if isEmptyUnified(u) {
			return fmt.Errorf("上游返回空响应（HTTP 200 但无正文、无工具调用、0 token）")
		}
		u.ToolAlias = uni.ToolAlias
		writeSynthesizedStream(w, origin, u, rf.DisplayName, rf.UpstreamID)
		h.D.RecordUsage(agentID, rf.DisplayName, rf.ChannelID, u.PromptTk, u.CompletionTk,
			int(time.Since(start).Milliseconds()), 200, "")
		return nil
	}

	for attempt := 0; ; attempt++ {
		if !IsEventStream(resp.Header) {
			return nonStream(resp)
		}
		sink := newSSESink(w)
		var tr streamTranslator
		if origin == ProtoAnthropic {
			tr = newAnthropicStream(sink, rf.DisplayName)
		} else {
			tr = newResponsesStream(sink, rf.DisplayName, uni.ToolAlias)
		}
		meaningful := false
		promptTk, compTk := 0, 0
		finishReason := ""
		reader := NewSSEReader(resp.Body)
		for {
			_, data, ok := reader.Next()
			if !ok {
				break
			}
			data = strings.TrimSpace(data)
			if data == "" || data == "[DONE]" {
				continue
			}
			var ch chatSSEChunk
			if json.Unmarshal([]byte(data), &ch) != nil {
				continue
			}
			if ch.Usage != nil {
				if ch.Usage.PromptTokens > 0 {
					promptTk = ch.Usage.PromptTokens
				}
				if ch.Usage.CompletionTokens > 0 {
					compTk = ch.Usage.CompletionTokens
				}
			}
			for _, c := range ch.Choices {
				if c.Delta != nil {
					if c.Delta.Content != "" {
						meaningful = true
						sink.commit()
						tr.textDelta(c.Delta.Content)
					}
					for _, tc := range c.Delta.ToolCalls {
						if tc.ID != "" || tc.Function.Name != "" || tc.Function.Arguments != "" {
							meaningful = true
							sink.commit()
						}
						tr.toolDelta(tc.Index, tc.ID, tc.Function.Name, tc.Function.Arguments)
					}
				}
				if c.FinishReason != "" {
					finishReason = c.FinishReason
				}
			}
		}
		resp.Body.Close()
		// 上游流中途断开（例如长回答跑到一半连接被掐）：SSEReader 的扫描错误
		// 以前被静默吞掉，半截回答被当成正常结束。这里显式区分：
		// - 还没向客户端写出任何字节（meaningful=false）：可安全重试（与空壳同策略）；
		// - 已经写出过内容：发协议错误事件收尾并记录失败，绝不伪造正常 finish。
		if rerr := reader.Err(); rerr != nil {
			if meaningful {
				msg := "上游流中途断开: " + rerr.Error()
				tr.fail(msg)
				sink.flush()
				h.D.RecordUsage(agentID, rf.DisplayName, rf.ChannelID, promptTk, compTk,
					int(time.Since(start).Milliseconds()), 502, msg)
				return fmt.Errorf("%s", msg)
			}
			if attempt >= 3 {
				return fmt.Errorf("上游流在首包前断开: %w", rerr)
			}
			time.Sleep(transientBackoff(attempt))
			rc, gerr := req.GetBody()
			if gerr != nil {
				return fmt.Errorf("上游流断开，且无法重试: %w", gerr)
			}
			req2 := req.Clone(req.Context())
			req2.Body = rc
			var derr error
			resp, derr = Do(req2)
			if derr != nil {
				if isTransientUpstreamErr(derr) && attempt+1 < 3 {
					continue
				}
				return derr
			}
			continue
		}
		if meaningful {
			tr.finish(finishReason, promptTk, compTk)
			sink.flush()
			h.D.RecordUsage(agentID, rf.DisplayName, rf.ChannelID, promptTk, compTk,
				int(time.Since(start).Milliseconds()), 200, "")
			return nil
		}
		if attempt >= len(emptyShellDelays) {
			return fmt.Errorf("上游返回空响应（HTTP 200 但无正文、无工具调用、0 token）")
		}
		// 空壳重试 len(emptyShellDelays) 次（退避 500/1000/2000/4000/8000ms，共 15.5s，
		// 客户端尚未收到任何字节，可安全重发）
		time.Sleep(emptyShellBackoff(attempt))
		rc, gerr := req.GetBody()
		if gerr != nil {
			return fmt.Errorf("上游返回空响应，且无法重试: %w", gerr)
		}
		req2 := req.Clone(req.Context())
		req2.Body = rc
		var derr error
		resp, derr = Do(req2)
		if derr != nil {
			return derr
		}
	}
}

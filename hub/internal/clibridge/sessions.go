// Package clibridge 会话文件读取：WebUI 的历史消息直接来自 CLI 自己的会话存储，
// 不另存一份。四家 CLI 的落盘位置与格式均为 2026-12-18 实测。
package clibridge

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

// ToolCall 一次工具调用（WebUI 折叠展示：调了什么、参数、结果）。
type ToolCall struct {
	ID      string `json:"id,omitempty"`
	Name    string `json:"name"`
	Input   string `json:"input,omitempty"`   // 参数摘要（截断）
	Result  string `json:"result,omitempty"`  // 结果摘要（截断）
	IsError bool   `json:"is_error,omitempty"`
}

// Msg 一条对话消息（供 WebUI 呈现）。
type Msg struct {
	Role      string `json:"role"` // user | assistant
	Text      string `json:"text"`
	Model     string `json:"model,omitempty"`
	Timestamp string `json:"ts,omitempty"`
	// 系统注入（system-reminder / environment_context / skills 清单）一律丢弃，
	// 界面上只显示人真正说的话和模型真正的回复。

	// ---- WebUI 增强块（CLI 只显示文本，Web 解析得更透）----
	Tools    []ToolCall `json:"tools,omitempty"`    // 本条消息附带/附近的工具调用
	Thinking string     `json:"thinking,omitempty"` // 思考过程（折叠显示）

	// ---- 枢纽补记的失败记录（CLI 会话文件里没有失败轮次，由 chats 表补进来）----
	Stage     string `json:"stage,omitempty"`      // "fail" 时前端画错误卡
	Err       string `json:"err,omitempty"`        // 错误原文
	RetryText string `json:"retry_text,omitempty"` // 原问题（重试按钮用）
}

// 噪音前缀：各 CLI 往 user 消息里塞的系统提示，全部过滤掉。
var noisePrefixes = []string{
	"<system-reminder>",
	"<environment_context>",
	"<plugin-hook-context>",
	"<skills_instructions>",
	"<EXTREMELY_IMPORTANT>",
	"<user_instructions>",
	"<workspace_instructions>",
	"会话上下文",
	"# AGENTS.md",
	"# 全局工作约定",
	"Below is the full content of your",
	"You have superpowers",
	"This session is a continuation",
}

func isNoise(s string) bool {
	return stripNoise(s) == ""
}

// stripNoise 剪掉 CLI 注入的系统块，只留人话。
// 各 CLI 把 system-reminder / environment_context / skills 清单等塞在 user 消息里，
// 真话往往在这些块之后（实测 mcode：system-reminder 在前，真话在末尾）。
func stripNoise(s string) string {
	t := s
	// 成对标签块整段剪掉（可跨行）
	for _, tag := range []string{"system-reminder", "environment_context", "plugin-hook-context",
		"skills_instructions", "EXTREMELY_IMPORTANT", "user_instructions", "workspace_instructions"} {
		for {
			open := "<" + tag + ">"
			close := "</" + tag + ">"
			i := strings.Index(t, open)
			if i < 0 {
				break
			}
			j := strings.Index(t[i:], close)
			if j < 0 {
				// 没闭合：从 open 起到结尾全剪
				t = t[:i]
				break
			}
			t = t[:i] + t[i+j+len(close):]
		}
	}
	t = strings.TrimSpace(t)
	if t == "" {
		return ""
	}
	// 整段是系统说明的（无成对标签的老式注入）
	for _, p := range noisePrefixes {
		if strings.HasPrefix(t, p) {
			return ""
		}
	}
	return t
}

// truncRun 长文本截断（工具参数/结果在 UI 折叠条里只显示摘要）。
func truncRun(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// blocksOf 从 content 数组解出 文本/工具调用/思考 三类块。
// 兼容三种类型名：text|input_text|output_text（文本）、
// tool_use（claude 扁平）、thinking|reasoning（思考）。
func blocksOf(raw json.RawMessage) (text string, tools []ToolCall, thinking string) {
	var arr []struct {
		Type     string          `json:"type"`
		Text     string          `json:"text"`
		Thinking string          `json:"thinking"`
		ID       string          `json:"id"`
		Name     string          `json:"name"`
		Input    json.RawMessage `json:"input"`
	}
	if err := json.Unmarshal(raw, &arr); err != nil {
		var st string
		if json.Unmarshal(raw, &st) == nil {
			return st, nil, ""
		}
		return "", nil, ""
	}
	var b strings.Builder
	for _, c := range arr {
		switch c.Type {
		case "text", "input_text", "output_text":
			if c.Text != "" {
				if b.Len() > 0 {
					b.WriteString("\n")
				}
				b.WriteString(c.Text)
			}
		case "thinking", "reasoning":
			if c.Thinking != "" {
				th := c.Thinking
				if thinking != "" {
					th = thinking + "\n" + th
				}
				thinking = th
			} else if c.Text != "" {
				thinking = c.Text
			}
		case "tool_use":
			tc := ToolCall{ID: c.ID, Name: c.Name}
			if len(c.Input) > 0 {
				tc.Input = truncRun(string(c.Input), 300)
			}
			tools = append(tools, tc)
		}
	}
	return b.String(), tools, thinking
}

// textOf 从 content 数组里抽纯文本。
func textOf(raw json.RawMessage) string {
	var arr []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &arr); err != nil {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			return s
		}
		return ""
	}
	var b strings.Builder
	for _, c := range arr {
		if (c.Type == "text" || c.Type == "input_text" || c.Type == "output_text") && c.Text != "" {
			if b.Len() > 0 {
				b.WriteString("\n")
			}
			b.WriteString(c.Text)
		}
	}
	return b.String()
}

// ---------- 定位：席位 → 会话文件 ----------

// FindSessionFile 按 CLI 类型 + session id 找到会话文件路径（找不到返回空）。
func FindSessionFile(cli, sid, cwd string) string {
	switch cli {
	case "Claude Code":
		return claudeFile(sid, cwd)
	case "Codex":
		return codexFile(sid)
	case "DSH":
		return dshFile(sid, cwd)
	case "MiniMax CLI":
		return mcodeFile(sid)
	}
	return ""
}

// cwdHash claude/dsh 的目录编码：绝对路径 → 目录名（/ 和 ~ 等替换成 -）。
func cwdHash(cwd string) string {
	abs, err := filepath.Abs(cwd)
	if err != nil {
		abs = cwd
	}
	// claude: /home/user/project → -home-user-project（非 ASCII 字符变 -）
	// dsh:    /home/user/project → --home-user-project--（非 ASCII 转 ~XXXX~）
	var b strings.Builder
	for _, r := range abs {
		if r < 128 && (r == '/' || r == '.' || r == '_' || r == '-' || r == ' ') {
			b.WriteRune('-')
		} else if r >= 128 {
			b.WriteRune('-') // claude 风格：非 ASCII 一律变 -
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// dshHash DSH 目录编码：非 ASCII 用 ~XXXX 十六进制。
func dshHash(cwd string) string {
	abs, _ := filepath.Abs(cwd)
	var b strings.Builder
	b.WriteString("--")
	for _, r := range abs {
		if r < 128 {
			switch r {
			case '/', '.', '_', ' ', '-':
				b.WriteRune('-')
			default:
				b.WriteRune(r)
			}
		} else {
			fmt.Fprintf(&b, "~%04X", r)
		}
	}
	b.WriteString("--")
	return b.String()
}

func claudeFile(sid, cwd string) string {
	if sid == "" {
		return ""
	}
	home, _ := os.UserHomeDir()
	// 会话可能落在任何一个项目目录（cwd 变了就是另一个目录），按 sid 全项目扫
	pat := filepath.Join(home, ".claude", "projects")
	if cwd != "" {
		if f := filepath.Join(pat, cwdHash(cwd), sid+".jsonl"); fileExists(f) {
			return f
		}
	}
	dirs, _ := filepath.Glob(filepath.Join(pat, "*"))
	for _, d := range dirs {
		if f := filepath.Join(d, sid+".jsonl"); fileExists(f) {
			return f
		}
	}
	return ""
}

func codexFile(sid string) string {
	if sid == "" {
		return ""
	}
	home, _ := os.UserHomeDir()
	// ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<sid>.jsonl
	hits, _ := filepath.Glob(filepath.Join(home, ".codex", "sessions", "*", "*", "*", "rollout-*"+sid+"*.jsonl"))
	sort.Strings(hits)
	if len(hits) > 0 {
		return hits[len(hits)-1]
	}
	return ""
}

func dshFile(sid, cwd string) string {
	if sid == "" {
		return ""
	}
	home, _ := os.UserHomeDir()
	name := sid
	if !strings.HasPrefix(name, "session-") {
		name = "session-" + sid
	}
	if cwd != "" {
		if d := filepath.Join(home, ".dsh", "sessions", dshHash(cwd), name); dirExists(d) {
			if f := filepath.Join(d, "session.v4.jsonl.zstd"); fileExists(f) {
				return f
			}
		}
	}
	dirs, _ := filepath.Glob(filepath.Join(home, ".dsh", "sessions", "*", name))
	for _, d := range dirs {
		if f := filepath.Join(d, "session.v4.jsonl.zstd"); fileExists(f) {
			return f
		}
	}
	return ""
}

func mcodeFile(sid string) string {
	if sid == "" {
		return ""
	}
	home, _ := os.UserHomeDir()
	// 目录名：session_<base64url(sid)>（base64 无填充）
	cands := []string{
		base64.RawURLEncoding.EncodeToString([]byte(sid)),
		base64.RawStdEncoding.EncodeToString([]byte(sid)),
	}
	for _, c := range cands {
		hits, _ := filepath.Glob(filepath.Join(home, ".minimax", "v2", "sessions", "*", "*", "*",
			"*-session_"+c+"/messages.jsonl"))
		sort.Strings(hits)
		if len(hits) > 0 {
			return hits[len(hits)-1]
		}
	}
	return ""
}

// LatestSessionID 该 CLI 在指定 cwd 下最近一次会话的 id（首次接管已有会话时用）。
func LatestSessionID(cli, cwd string) string {
	home, _ := os.UserHomeDir()
	switch cli {
	case "Claude Code":
		files, _ := filepath.Glob(filepath.Join(home, ".claude", "projects", cwdHash(cwd), "*.jsonl"))
		sortByModTime(files)
		if len(files) > 0 {
			return strings.TrimSuffix(filepath.Base(files[len(files)-1]), ".jsonl")
		}
	case "Codex":
		files, _ := filepath.Glob(filepath.Join(home, ".codex", "sessions", "*", "*", "*", "rollout-*.jsonl"))
		sortByModTime(files)
		if len(files) > 0 {
			b := strings.TrimSuffix(filepath.Base(files[len(files)-1]), ".jsonl")
			// rollout-<ts>-<sid>：取最后一个 - 之后
			if i := strings.LastIndex(b, "-"); i > 0 {
				// sid 自身含 -，用 session_meta 校正更稳
				if sid := codexMetaID(files[len(files)-1]); sid != "" {
					return sid
				}
				return b[i+1:]
			}
		}
	case "DSH":
		dirs, _ := filepath.Glob(filepath.Join(home, ".dsh", "sessions", dshHash(cwd), "session-*"))
		sortDirByModTime(dirs)
		if len(dirs) > 0 {
			return filepath.Base(dirs[len(dirs)-1])
		}
	case "MiniMax CLI":
		hits, _ := filepath.Glob(filepath.Join(home, ".minimax", "v2", "sessions", "*", "*", "*", "*-session_*/messages.jsonl"))
		sortByModTime(hits)
		if len(hits) > 0 {
			dir := filepath.Base(filepath.Dir(hits[len(hits)-1]))
			enc := dir[strings.Index(dir, "session_")+len("session_"):]
			if raw, err := base64.RawURLEncoding.DecodeString(enc); err == nil {
				return string(raw)
			}
			if raw, err := base64.RawStdEncoding.DecodeString(enc); err == nil {
				return string(raw)
			}
		}
	}
	return ""
}

func codexMetaID(f string) string {
	fh, err := os.Open(f)
	if err != nil {
		return ""
	}
	defer fh.Close()
	sc := bufio.NewScanner(fh)
	for i := 0; i < 3 && sc.Scan(); i++ {
		var m struct {
			Type    string `json:"type"`
			Payload struct {
				ID string `json:"id"`
			} `json:"payload"`
		}
		if json.Unmarshal(sc.Bytes(), &m) == nil && m.Type == "session_meta" && m.Payload.ID != "" {
			return m.Payload.ID
		}
	}
	return ""
}

// ---------- 读取：会话文件 → 消息列表 ----------

// ReadMessages 读该席位的对话消息（纯人话，噪音已滤）。
func ReadMessages(cli, sid, cwd string) ([]Msg, error) {
	f := FindSessionFile(cli, sid, cwd)
	if f == "" {
		return []Msg{}, nil
	}
	switch cli {
	case "Claude Code":
		return readClaude(f)
	case "Codex":
		return readCodex(f)
	case "DSH":
		return readDSH(f)
	case "MiniMax CLI":
		return readMcode(f)
	}
	return []Msg{}, nil
}

func readClaude(f string) ([]Msg, error) {
	fh, err := os.Open(f)
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	out := []Msg{}
	sc := bufio.NewScanner(fh)
	sc.Buffer(make([]byte, 1024*1024), 32*1024*1024)
	// tool_use → tool_result 配对表（claude 把结果放在下一条 user 消息的 content 里）
	pending := map[string]*ToolCall{}
	appendMsg := func(m Msg) { out = append(out, m) }
	for sc.Scan() {
		var m struct {
			Type    string `json:"type"`
			Message struct {
				Role    string          `json:"role"`
				Model   string          `json:"model"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
			Timestamp string `json:"timestamp"`
			IsSide    bool   `json:"isSidechain"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if m.IsSide || (m.Type != "user" && m.Type != "assistant") {
			continue
		}
		// user 消息可能只装 tool_result（没有真人话）——回填配对，不产消息
		if m.Type == "user" {
			var arr []struct {
				Type        string          `json:"type"`
				ToolUseID   string          `json:"tool_use_id"`
				Content     json.RawMessage `json:"content"`
				IsError     bool            `json:"is_error"`
			}
			if json.Unmarshal(m.Message.Content, &arr) == nil {
				hadResult := false
				for _, b := range arr {
					if b.Type != "tool_result" {
						continue
					}
					hadResult = true
					if tc, ok := pending[b.ToolUseID]; ok {
						var rs string
						if json.Unmarshal(b.Content, &rs) != nil {
							var segs []struct {
								Text string `json:"text"`
							}
							if json.Unmarshal(b.Content, &segs) == nil {
								for _, sg := range segs {
									rs += sg.Text
								}
							}
						}
						tc.Result = truncRun(rs, 600)
						tc.IsError = b.IsError
						delete(pending, b.ToolUseID)
					}
				}
				if hadResult && stripNoise(textOf(m.Message.Content)) == "" {
					continue // 纯工具结果消息，吞掉
				}
			}
		}
		txt, tools, thinking := blocksOf(m.Message.Content)
		txt = stripNoise(txt)
		if txt == "" && tools == nil && thinking == "" {
			continue
		}
		msg := Msg{Role: m.Message.Role, Text: txt, Model: m.Message.Model, Timestamp: m.Timestamp,
			Tools: tools, Thinking: truncRun(thinking, 2000)}
		for i := range msg.Tools {
			pending[msg.Tools[i].ID] = &msg.Tools[i]
		}
		appendMsg(msg)
	}
	return out, nil
}

func readCodex(f string) ([]Msg, error) {
	fh, err := os.Open(f)
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	out := []Msg{}
	sc := bufio.NewScanner(fh)
	sc.Buffer(make([]byte, 1024*1024), 32*1024*1024)
	for sc.Scan() {
		var m struct {
			Type      string          `json:"type"`
			Timestamp string          `json:"timestamp"`
			Payload   json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if m.Type != "response_item" {
			continue
		}
		var pl struct {
			Type      string          `json:"type"`
			Role      string          `json:"role"`
			Model     string          `json:"model"`
			Content   json.RawMessage `json:"content"`
			CallID    string          `json:"call_id"`
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
			Output    json.RawMessage `json:"output"`
		}
		if json.Unmarshal(m.Payload, &pl) != nil {
			continue
		}
		switch pl.Type {
		case "message":
			role := pl.Role
			if role != "user" && role != "assistant" {
				continue // developer/system 不要
			}
			txt := stripNoise(textOf(pl.Content))
			if txt == "" {
				continue
			}
			out = append(out, Msg{Role: role, Text: txt, Model: pl.Model, Timestamp: m.Timestamp})
		case "function_call":
			tc := ToolCall{ID: pl.CallID, Name: pl.Name}
			if len(pl.Arguments) > 0 {
				tc.Input = truncRun(string(pl.Arguments), 300)
			}
			// 挂到最近一条 assistant 消息；没有就造一条
			if n := len(out); n > 0 && out[n-1].Role == "assistant" {
				out[n-1].Tools = append(out[n-1].Tools, tc)
			} else {
				out = append(out, Msg{Role: "assistant", Tools: []ToolCall{tc}, Timestamp: m.Timestamp})
			}
		case "function_call_output":
			for i := len(out) - 1; i >= 0; i-- {
				done := false
				for j := range out[i].Tools {
					if out[i].Tools[j].ID == pl.CallID {
						out[i].Tools[j].Result = truncRun(string(pl.Output), 600)
						done = true
						break
					}
				}
				if done {
					break
				}
			}
		}
	}
	return out, nil
}

func readDSH(f string) ([]Msg, error) {
	// zstd 压缩：zstdcat 解到 stdout（系统有 /usr/bin/zstd）
	cmd := exec.Command("zstdcat", f)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	out := []Msg{}
	sc := bufio.NewScanner(pipe)
	sc.Buffer(make([]byte, 1024*1024), 32*1024*1024)
	for sc.Scan() {
		var e struct {
			Type string `json:"type"`
			Time int64  `json:"time"`
			Data struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
				Message struct {
					Role    string          `json:"role"`
					Content json.RawMessage `json:"content"`
				} `json:"message"`
			} `json:"data"`
		}
		if json.Unmarshal(sc.Bytes(), &e) != nil {
			continue
		}
		switch e.Type {
		case "user/message":
			if e.Data.Role != "user" {
				continue
			}
			txt := stripNoise(textOf(e.Data.Content))
			if txt == "" {
				continue
			}
			out = append(out, Msg{Role: "user", Text: txt})
		case "assistant/message":
			txt := stripNoise(textOf(e.Data.Message.Content))
			if txt == "" {
				continue
			}
			out = append(out, Msg{Role: "assistant", Text: txt})
		}
	}
	cmd.Wait()
	return out, nil
}

func readMcode(f string) ([]Msg, error) {
	fh, err := os.Open(f)
	if err != nil {
		return nil, err
	}
	defer fh.Close()
	out := []Msg{}
	sc := bufio.NewScanner(fh)
	sc.Buffer(make([]byte, 1024*1024), 32*1024*1024)
	for sc.Scan() {
		var m struct {
			Message struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		role := m.Message.Role
		if role != "user" && role != "assistant" {
			continue
		}
		txt := stripNoise(textOf(m.Message.Content))
		if txt == "" {
			continue
		}
		out = append(out, Msg{Role: role, Text: txt})
	}
	return out, nil
}

// ---------- 小工具 ----------

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func sortByModTime(files []string) {
	sort.Slice(files, func(i, j int) bool {
		si, _ := os.Stat(files[i])
		sj, _ := os.Stat(files[j])
		if si == nil || sj == nil {
			return false
		}
		return si.ModTime().After(sj.ModTime())
	})
}

func sortDirByModTime(dirs []string) {
	sort.Slice(dirs, func(i, j int) bool {
		si, _ := os.Stat(dirs[i])
		sj, _ := os.Stat(dirs[j])
		if si == nil || sj == nil {
			return false
		}
		return si.ModTime().After(sj.ModTime())
	})
}

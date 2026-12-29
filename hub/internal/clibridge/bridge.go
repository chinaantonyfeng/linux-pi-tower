// Package clibridge 桥接各 CLI 的非交互模式：
// 发消息 → 起对应 CLI 子进程 → 解析各自 NDJSON 事件 → 流式回调。
// 事件格式均经 2026-12-18 实测验证（claude/codex/dsh/mcode）。
package clibridge

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Ev 解析后的统一事件。
type Ev struct {
	Text  string // 增量文本
	Tail  string // 段落完成后的累计文本（可空）
	Done  bool   // 本轮结束
	SID   string // CLI 会话 id（用于续接）
	InTk  int
	OutTk int
	Model string
}

// Opt 一次调用的可选参数。各 CLI 支持情况不同（2026-12-18 实测）：
//
//	Claude Code: Model 只认 settings.json 里映射过的名字；Effort 支持 low/medium/high/xhigh/max
//	Codex:       Model 走 -m；Effort 走 -c model_reasoning_effort
//	DSH:         两者都不支持（模型钉在 profile）
//	MiniMax CLI: Model 走 --model provider/model；Effort 不支持（会报错）
type Opt struct {
	Model  string
	Effort string
	Token  string // 该席位的枢纽令牌：注入 HUB_SEAT_TOKEN，供 Codex/DSH 按 env_key 取用
}

// Runner 一个 CLI 的执行器。cwd=工作目录（DSH resume 必须回原 cwd，实测）。
type Runner func(ctx context.Context, prompt, sid, cwd string, o Opt, onDelta func(string)) (Ev, error)

// 当前次调用的席位令牌（runCmd 的签名不含 Opt，用包级变量传递；
// 同一席位有互斥锁保证串行，不同席位并发时各自进程独立，不受影响）。
var tokForRun string

func currentToken() string { return tokForRun }

// runCmd 起子进程、逐行喂给 parse，超时 kill。
func runCmd(ctx context.Context, timeout time.Duration, dir string, argv []string,
	parse func(line string, acc *strings.Builder, ev *Ev)) (Ev, error) {
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, argv[0], argv[1:]...)
	if dir != "" {
		cmd.Dir = dir
	}
	env := append(envForCLI(), "HUB_BRIDGE=1")
	if dir != "" {
		// 必须同步 PWD：Go 的 cmd.Dir 只 chdir，不改继承来的 PWD 环境变量。
		// 实测 mcode 用 $PWD 当 session 的 workspace 记账（枢纽进程 cwd=apihub）
		// ⇒ 会话 workspace 记成 apihub，之后 --cwd 对不上就报
		// "Session workspace does not match --cwd"（17号 无法交流的根因）。
		env = append(env, "PWD="+dir)
	}
	if tok := currentToken(); tok != "" {
		env = append(env, "HUB_SEAT_TOKEN="+tok)
	}
	cmd.Env = env
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return Ev{}, err
	}
	// stdin：codex 见不到 TTY 时会尝试"再从 stdin 读补充输入"，
	// 若 stdin 直接 EOF 就空跑退出（只有 user 无 assistant，表现为空回复）。
	// 给一个可读但立即可关的 pipe，写完空行就关，让它明确"没有额外输入"。
	cmd.Stdin = strings.NewReader("")
	// 捕获 stderr：上游失败时 CLI 往往只往 stderr 报一句，丢了就只剩"空回复"看不出原因
	var errBuf strings.Builder
	cmd.Stderr = &errWriter{b: &errBuf}
	if err := cmd.Start(); err != nil {
		return Ev{}, fmt.Errorf("启动 %s 失败: %w", argv[0], err)
	}
	ev := Ev{}
	acc := &strings.Builder{}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	for sc.Scan() {
		parse(sc.Text(), acc, &ev)
	}

	cmd.Wait()
	ev.Tail = acc.String()
	if strings.TrimSpace(ev.Tail) == "" {
		// 没拿到任何回复：把 stderr 末段带出去，别让调用方只看到空白
		e := strings.TrimSpace(errBuf.String())
		if e != "" {
			lines := strings.Split(e, "\n")
			if len(lines) > 6 {
				lines = lines[len(lines)-6:]
				e = strings.Join(lines, "\n")
			}
			return ev, fmt.Errorf("%s 未返回内容：%s", argv[0], e)
		}
	}
	ev.Done = true
	return ev, nil
}

// errWriter 收集 stderr（只保留末尾若干字节，防超大输出吃内存）。
type errWriter struct{ b *strings.Builder }

func (w *errWriter) Write(p []byte) (int, error) {
	if w.b.Len() < 64*1024 {
		w.b.Write(p)
	}
	return len(p), nil
}

// envForCLI 继承父进程环境（CLI 的凭据/代理等设置都在里面，剥掉会让它连不上上游），
// 只强制覆盖 PATH 与 TERM —— systemd 起的服务 PATH 可能缺 ~/.local/bin。
func envForCLI() []string {
	out := []string{}
	for _, kv := range os.Environ() {
		if strings.HasPrefix(kv, "PATH=") || strings.HasPrefix(kv, "TERM=") || strings.HasPrefix(kv, "PWD=") {
			continue
		}
		out = append(out, kv)
	}
	// 用户级安装优先：$HOME/.local/bin 放最前（systemd 的 PATH 常缺它）
	home, _ := os.UserHomeDir()
	localBin := filepath.Join(home, ".local", "bin")
	out = append(out,
		"PATH="+localBin+":/usr/local/bin:/usr/bin:/bin",
		"TERM=dumb",
	)
	return out
}

// j 从一行里解 JSON，失败返回 false。
func j(line string, v any) bool {
	if !strings.HasPrefix(strings.TrimSpace(line), "{") {
		return false
	}
	return json.Unmarshal([]byte(line), v) == nil
}

// ---------- Claude Code ----------
// 实测事件：{"type":"assistant","message":{...,"content":[{"type":"text","text":"…"}]}}
// 终块 {"type":"result","result":"…","session_id":"…","usage":{...},"modelUsage":{"<model>":{...}}}

// Claude Claude Code（claude -p）。
func Claude(ctx context.Context, prompt, sid, cwd string, o Opt, onDelta func(string)) (Ev, error) {
	tokForRun = o.Token
	argv := []string{"claude", "-p", prompt, "--output-format", "stream-json", "--verbose",
		"--permission-mode", "bypassPermissions"}
	if o.Model != "" {
		argv = append(argv, "--model", o.Model)
	}
	if o.Effort != "" {
		argv = append(argv, "--effort", o.Effort)
	}
	if sid != "" {
		argv = append(argv, "--resume", sid)
	}
	return runCmd(ctx, 10*time.Minute, cwd, argv, func(line string, acc *strings.Builder, ev *Ev) {
		var m struct {
			Type      string `json:"type"`
			Subtype   string `json:"subtype"`
			SessionID string `json:"session_id"`
			Result    string `json:"result"`
			Message   struct {
				Model   string `json:"model"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"message"`
			Usage struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
			ModelUsage map[string]struct {
				InputTokens  int `json:"inputTokens"`
				OutputTokens int `json:"outputTokens"`
			} `json:"modelUsage"`
		}
		if !j(line, &m) {
			return
		}
		if m.SessionID != "" && ev.SID == "" {
			ev.SID = m.SessionID
		}
		if m.Type == "assistant" {
			for _, c := range m.Message.Content {
				if c.Type == "text" && c.Text != "" {
					acc.WriteString(c.Text)
					ev.Text = c.Text
					onDelta(c.Text)
				}
			}
			if m.Message.Model != "" {
				ev.Model = m.Message.Model
			}
			ev.InTk = m.Usage.InputTokens
			ev.OutTk = m.Usage.OutputTokens
		}
		if m.Type == "result" && m.Result != "" && acc.Len() == 0 {
			// 兜底：没收到 assistant 块时用 result
			acc.WriteString(m.Result)
			onDelta(m.Result)
		}
		if m.Type == "result" {
			for _, mu := range m.ModelUsage {
				ev.InTk = mu.InputTokens
				ev.OutTk = mu.OutputTokens
			}
		}
	})
}

// ---------- Codex ----------
// 实测事件：{"type":"item.completed","item":{"type":"agent_message","text":"…"}}
// 终块 {"type":"turn.completed","usage":{"input_tokens":..,"output_tokens":..}}

// Codex Codex CLI（codex exec --json）。
func Codex(ctx context.Context, prompt, sid, cwd string, o Opt, onDelta func(string)) (Ev, error) {
	tokForRun = o.Token
	argv := []string{"codex", "exec", "--json", "--skip-git-repo-check"}
	if sid != "" {
		argv = []string{"codex", "exec", "resume", sid, "--json", "--skip-git-repo-check"}
	}
	if o.Model != "" {
		argv = append(argv, "-m", o.Model)
	}
	if o.Effort != "" {
		argv = append(argv, "-c", "model_reasoning_effort="+o.Effort)
	}
	argv = append(argv, prompt)
	return runCmd(ctx, 10*time.Minute, cwd, argv, func(line string, acc *strings.Builder, ev *Ev) {
		var m struct {
			Type   string `json:"type"`
			Thread struct {
				ID string `json:"thread_id"`
			} `json:"thread.started"`
			Item struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"item"`
			ThreadID string `json:"thread_id"`
			Usage    struct {
				InputTokens  int `json:"input_tokens"`
				OutputTokens int `json:"output_tokens"`
			} `json:"usage"`
		}
		if !j(line, &m) {
			return
		}
		if m.Thread.ID != "" {
			ev.SID = m.Thread.ID
		}
		if m.ThreadID != "" {
			ev.SID = m.ThreadID
		}
		if m.Type == "item.completed" && m.Item.Type == "agent_message" && m.Item.Text != "" {
			acc.WriteString(m.Item.Text)
			ev.Text = m.Item.Text
			onDelta(m.Item.Text)
		}
		if m.Type == "turn.completed" {
			ev.InTk = m.Usage.InputTokens
			ev.OutTk = m.Usage.OutputTokens
		}
	})
}

// ---------- DSH ----------
// 实测事件：{"type":"text","text":"…"} / {"type":"final","sessionId":"…","text":"…"}
// usage 在 {"type":"status","phase":"step_end",...,"usage":{...}}

// DSH DSH（dsh headless --json）。
func DSH(ctx context.Context, prompt, sid, cwd string, o Opt, onDelta func(string)) (Ev, error) {
	tokForRun = o.Token
	// 模型切换：DSH 没有运行时模型参数，用 --patch 覆盖层实时指模型
	// （--patch 是 dsh 顶层参数，必须放 headless 前；覆盖层每次生成、用完即弃）。
	// 身份/设定归 DSH 自己的配置，桥接层不注入（2026-12-19 统帅令）。
	pf := ""
	if o.Model != "" {
		if p2, err := writeDSHPatch(o.Model); err == nil {
			pf = p2
		}
	}
	argv := []string{"dsh", "--profile", "headless", "--json"}
	if pf != "" {
		argv = []string{"dsh", "--patch", pf, "--profile", "headless", "--json"}
	}
	if sid != "" {
		argv = append(argv, "--session-id", sid)
	}
	argv = append(argv, prompt)
	return runCmd(ctx, 10*time.Minute, cwd, argv, func(line string, acc *strings.Builder, ev *Ev) {
		var m struct {
			Type      string `json:"type"`
			Text      string `json:"text"`
			SessionID string `json:"sessionId"`
			Phase     string `json:"phase"`
			Usage     struct {
				InputTokens  int `json:"inputTokens"`
				OutputTokens int `json:"outputTokens"`
			} `json:"usage"`
		}
		if !j(line, &m) {
			return
		}
		if m.SessionID != "" {
			ev.SID = m.SessionID
		}
		if m.Type == "text" && m.Text != "" {
			acc.WriteString(m.Text)
			ev.Text = m.Text
			onDelta(m.Text)
		}
		if m.Phase == "step_end" {
			ev.InTk = m.Usage.InputTokens
			ev.OutTk = m.Usage.OutputTokens
		}
		if m.Type == "final" && m.Text != "" && acc.Len() == 0 {
			acc.WriteString(m.Text)
			onDelta(m.Text)
		}
	})
}

// ---------- MiniMax CLI (mcode) ----------
// 实测事件：{"type":"item.completed","item":{"type":"agent_message","content":"…"}}
// 终块 {"type":"turn.completed","model":{"modelId":..},"usage":{...}}，SID=sessionId

// Mcode MiniMax CLI（mcode exec --output-format stream-json）。
func Mcode(ctx context.Context, prompt, sid, cwd string, o Opt, onDelta func(string)) (Ev, error) {
	tokForRun = o.Token
	argv := []string{"mcode", "exec", "--output-format", "stream-json", "--prompt-mode", "work"}
	if cwd != "" {
		// 显式给 --cwd：session 的 workspace 以它为准（只靠 cmd.Dir 会因为继承的 PWD
		// 记成枢纽进程目录 apihub，之后续聊就报 Session workspace does not match）
		argv = append(argv, "--cwd", cwd)
	}
	// mcode 不支持 --effort（会报 "does not support reasoning effort selection"），传了就跳过
	if o.Model != "" {
		argv = append(argv, "--model", o.Model)
	}
	if sid != "" {
		argv = append(argv, "--session", sid)
	}
	argv = append(argv, prompt)
	return runCmd(ctx, 10*time.Minute, cwd, argv, func(line string, acc *strings.Builder, ev *Ev) {
		var m struct {
			Type      string `json:"type"`
			SessionID string `json:"sessionId"`
			Item      struct {
				Type    string `json:"type"`
				Content string `json:"content"`
			} `json:"item"`
			Model struct {
				ModelID string `json:"modelId"`
			} `json:"model"`
			Usage struct {
				InputTokens  int `json:"inputTokens"`
				OutputTokens int `json:"outputTokens"`
			} `json:"usage"`
		}
		if !j(line, &m) {
			return
		}
		if m.SessionID != "" {
			ev.SID = m.SessionID
		}
		if m.Type == "item.completed" && m.Item.Type == "agent_message" && m.Item.Content != "" {
			acc.WriteString(m.Item.Content)
			ev.Text = m.Item.Content
			onDelta(m.Item.Content)
		}
		if m.Type == "turn.completed" {
			ev.InTk = m.Usage.InputTokens
			ev.OutTk = m.Usage.OutputTokens
			if m.Model.ModelID != "" {
				ev.Model = m.Model.ModelID
			}
		}
	})
}

// For 按 CLI 名取执行器。
func For(cli string) Runner {
	switch cli {
	case "Claude Code":
		return Claude
	case "Codex":
		return Codex
	case "DSH":
		return DSH
	case "MiniMax CLI":
		return Mcode
	}
	return nil
}

// writeDSHPatch 生成 DSH 的临时 --patch 覆盖层（用完即弃）：
// 只覆盖本轮模型（agent-default-model）；身份/设定归 DSH 自己的配置，不注入。
func writeDSHPatch(model string) (string, error) {
	if model == "" {
		return "", nil
	}
	dir := os.TempDir()
	p := filepath.Join(dir, fmt.Sprintf("dsh-patch-%d.yml", time.Now().UnixNano()))
	var b strings.Builder
	fmt.Fprintf(&b, "- id: agent-default-model\n  config:\n    provider: hub\n    model: %s\n", model)
	if err := os.WriteFile(p, []byte(b.String()), 0o600); err != nil {
		return "", err
	}
	return p, nil
}

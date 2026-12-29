// Package admin —— 对话台（WebUI 的 CLI 会话镜像）。
//
// 架构铁律（统帅 2026-12-18 拍板）：
//
//	会话真身 = CLI 自己的会话文件，枢纽只存「席位 → session id + cwd + cli」映射。
//	WebUI 的历史 = 实时解析 CLI 会话文件；WebUI 发消息 = 起对应 CLI 非交互模式 + resume。
//	于是 WebUI 与 CLI 天然是同一份会话，不存在两份数据。
package admin

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"apihub/internal/clibridge"
)

// SeatMeta 席位与 CLI 的绑定配置（存 settings 表，键 seat.<席位>）。
type SeatMeta struct {
	ID    string `json:"id"`    // 席位名，如「claude」
	CLI   string `json:"cli"`   // Claude Code | Codex | DSH | MiniMax CLI
	Cwd   string `json:"cwd"`   // 该 CLI 的工作目录（DSH resume 必须回原 cwd）
	Model string `json:"model"` // 展示用模型名
	Icon  string `json:"icon"`  // 图标文件名
	Role  string `json:"role"`  // 职责一句话
}

// DefaultSeats 预置席位（首次启动写入 settings，可后台改）。
// 身份/人格归各 CLI 自己的配置（CLAUDE.md / AGENTS.md 等），派塔台和 apihub 不注入。
// 席位只保留：ID / CLI / Cwd / Model / Icon / Role。
func DefaultSeats() []SeatMeta {
	return []SeatMeta{
		{ID: "claude", CLI: "Claude Code", Cwd: ".", Model: "", Icon: "claude.jpg", Role: "综合代码开发"},
		{ID: "codex", CLI: "Codex", Cwd: ".", Model: "", Icon: "codex.jpg", Role: "综合席位"},
		{ID: "mcode", CLI: "MiniMax CLI", Cwd: ".", Model: "", Icon: "mcode.jpg", Role: "多媒体前期"},
	}
}

func (a *Server) ensureSeats() {
	defs := DefaultSeats()
	byID := map[string]SeatMeta{}
	for _, s := range defs {
		byID[s.ID] = s
	}
	if a.S.Setting("seats_seeded") != "1" {
		for _, s := range defs {
			b, _ := json.Marshal(s)
			a.S.SetSetting("seat."+s.ID, string(b))
		}
		a.S.SetSetting("seats_seeded", "1")
		return
	}
	// 老库升级：18号 职责按统帅口径=综合席位。
	as, _ := a.S.ListAgents()
	for _, ag := range as {
		raw := a.S.Setting("seat." + ag.Name)
		if raw == "" {
			continue
		}
		var m SeatMeta
		if json.Unmarshal([]byte(raw), &m) != nil {
			continue
		}
		_, ok := byID[m.ID]
		if !ok {
			continue
		}
		changed := false
		if changed {
			if b, err := json.Marshal(m); err == nil {
				a.S.SetSetting("seat."+m.ID, string(b))
			}
		}
	}
}

// Seats 读全部席位配置。
func (a *Server) Seats() []SeatMeta {
	as, _ := a.S.ListAgents()
	out := []SeatMeta{}
	for _, ag := range as {
		raw := a.S.Setting("seat." + ag.Name)
		if raw == "" {
			continue
		}
		var m SeatMeta
		if json.Unmarshal([]byte(raw), &m) == nil && m.ID != "" {
			out = append(out, m)
		}
	}
	return out
}

func (a *Server) seatMeta(name string) (SeatMeta, bool) {
	raw := a.S.Setting("seat." + name)
	if raw == "" {
		return SeatMeta{}, false
	}
	var m SeatMeta
	if json.Unmarshal([]byte(raw), &m) != nil {
		return SeatMeta{}, false
	}
	return m, true
}

// ---------- 会话状态（服务端单份，CLI 页与 WebUI 同步） ----------

// pinnedMark 写进 Cwd 表示"用户已主动清空，别自动接管最近会话"。
const pinnedMark = "\x00pinned"

// seatState 某席位当前绑定的 CLI 会话 id + cwd。
type seatState struct {
	SessionID string `json:"session_id"`
	Cwd       string `json:"cwd"`
}

func (a *Server) loadState(seat string, m SeatMeta) seatState {
	raw := a.S.Setting("sess." + seat)
	if raw != "" {
		var st seatState
		if json.Unmarshal([]byte(raw), &st) == nil {
			// 有明确会话 id → 用它
			if st.SessionID != "" {
				return st
			}
			// 标了 pinned（用户主动清空过）→ 不要自动接管最近会话，否则"新开会话"永远做不到
			if st.Cwd == pinnedMark {
				return seatState{Cwd: m.Cwd}
			}
		}
	}
	// 首次接管：自动挂上该 CLI 在该 cwd 下最近的会话（老板在终端聊过的内容立刻能在 WebUI 看到）
	sid := clibridge.LatestSessionID(m.CLI, m.Cwd)
	st := seatState{SessionID: sid, Cwd: m.Cwd}
	if sid != "" {
		if b, err := json.Marshal(st); err == nil {
			a.S.SetSetting("sess."+seat, string(b))
		}
	}
	return st
}

func (a *Server) saveState(seat string, st seatState) {
	if b, err := json.Marshal(st); err == nil {
		a.S.SetSetting("sess."+seat, string(b))
	}
}

// ---------- 端点 ----------

// RoutesChat 挂对话相关路由。
func (a *Server) RoutesChat(mux *http.ServeMux) {
	a.ensureSeats()
	mux.HandleFunc("/admin/api/seats", a.guard(a.seats))
	mux.HandleFunc("/admin/api/chat", a.guard(a.chatHistory))
	mux.HandleFunc("/admin/api/send", a.guard(a.sendStream))
	mux.HandleFunc("/admin/api/active", a.guard(a.activeSeat))
	mux.HandleFunc("/admin/api/clear", a.guard(a.clearChat))
	mux.HandleFunc("/admin/api/files", a.guard(a.fileList))
	mux.HandleFunc("/admin/api/file", a.guard(a.fileServe))
	mux.HandleFunc("/admin/api/upload", a.guard(a.upload))
	mux.HandleFunc("/admin/api/slash", a.guard(a.slashCommands))
	mux.HandleFunc("/admin/api/caps", a.guard(a.seatCaps))
	mux.HandleFunc("/admin/api/seatpref", a.guard(a.seatPrefSet))
	mux.HandleFunc("/admin/api/artifacts", a.guard(a.artifacts))
	mux.HandleFunc("/admin/api/artifact", a.guard(a.artifactGet))
}

// seats 返回全部席位 + 当前激活席位 + 各自绑定的会话。
func (a *Server) seats(w http.ResponseWriter, r *http.Request) {
	ss := a.Seats()
	type seatOut struct {
		SeatMeta
		SessionID string `json:"session_id"`
		Messages  int    `json:"messages"`
	}
	out := []seatOut{}
	for _, m := range ss {
		st := a.loadState(m.ID, m)
		n := 0
		if msgs, err := clibridge.ReadMessages(m.CLI, st.SessionID, st.Cwd); err == nil {
			n = len(msgs)
		}
		out = append(out, seatOut{SeatMeta: m, SessionID: st.SessionID, Messages: n})
	}
	writeJSON(w, 200, map[string]any{"seats": out, "active": a.S.ActiveSeat()})
}

// chatHistory 某席位的历史消息（直接读 CLI 会话文件）。
func (a *Server) chatHistory(w http.ResponseWriter, r *http.Request) {
	seat := r.URL.Query().Get("seat")
	if seat == "" {
		seat = a.S.ActiveSeat()
	}
	m, ok := a.seatMeta(seat)
	if !ok {
		writeErr(w, 404, "席位不存在: "+seat)
		return
	}
	st := a.loadState(seat, m)
	msgs, err := clibridge.ReadMessages(m.CLI, st.SessionID, st.Cwd)
	if err != nil {
		writeErr(w, 500, "读会话文件失败: "+err.Error())
		return
	}
	// 补回枢纽记的失败轮次：CLI 会话文件里没有失败轮次，不补的话「刷新一下错误就没了」。
	if rows, e2 := a.S.ListChats(seat, 200); e2 == nil {
		for _, row := range rows {
			if row.Status != "error" {
				continue
			}
			var meta struct {
				Stage     string `json:"stage"`
				Err       string `json:"err"`
				RetryText string `json:"retry_text"`
			}
			_ = json.Unmarshal([]byte(row.Meta), &meta)
			if meta.Stage == "" {
				meta.Stage = "fail"
			}
			if meta.Err == "" {
				meta.Err = row.Content
			}
			// created_at 是本地时间 "2006-01-02 15:04:05" → 转 RFC3339，跟 CLI 的 ts 对齐排序
			ts := row.CreatedAt
			if t, e3 := time.ParseInLocation("2006-01-02 15:04:05", row.CreatedAt, time.Local); e3 == nil {
				ts = t.Format(time.RFC3339)
			}
			msgs = append(msgs, clibridge.Msg{Role: "assistant", Stage: meta.Stage, Err: meta.Err, RetryText: meta.RetryText, Timestamp: ts})
		}
		parseTs := func(s string) (time.Time, bool) {
			if s == "" {
				return time.Time{}, false
			}
			for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05"} {
				if t, err := time.Parse(layout, s); err == nil {
					return t, true
				}
			}
			return time.Time{}, false
		}
		sort.SliceStable(msgs, func(i, j int) bool {
			ti, ok1 := parseTs(msgs[i].Timestamp)
			tj, ok2 := parseTs(msgs[j].Timestamp)
			if !ok1 || !ok2 {
				return false
			}
			return ti.Before(tj)
		})
	}
	writeJSON(w, 200, map[string]any{
		"seat": seat, "cli": m.CLI, "session_id": st.SessionID, "cwd": st.Cwd,
		"messages": msgs, "count": len(msgs),
	})
}

// activeSeat 读/写当前激活席位（GET 读，POST 切）。
func (a *Server) activeSeat(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var in struct {
			Seat string `json:"seat"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Seat == "" {
			writeErr(w, 400, "seat 必填")
			return
		}
		if _, ok := a.seatMeta(in.Seat); !ok {
			writeErr(w, 404, "席位不存在")
			return
		}
		a.S.SetActiveSeat(in.Seat)
		writeJSON(w, 200, map[string]any{"ok": true, "active": in.Seat})
		return
	}
	writeJSON(w, 200, map[string]any{"active": a.S.ActiveSeat()})
}

// clearChat 清空某席位会话（= 新开一轮：解绑 session id，文件保留不动）。
func (a *Server) clearChat(w http.ResponseWriter, r *http.Request) {
	seat := r.URL.Query().Get("seat")
	if seat == "" {
		seat = a.S.ActiveSeat()
	}
	// 写 pinned：既不自动捡回旧会话，下次发消息由 CLI 开全新会话
	if b, err := json.Marshal(seatState{SessionID: "", Cwd: pinnedMark}); err == nil {
		a.S.SetSetting("sess."+seat, string(b))
	}
	// 开新会话时顺手清掉该席位补记的失败记录（chats 表只存失败轮次）
	a.S.ClearChats(seat)
	writeJSON(w, 200, map[string]any{"ok": true, "seat": seat, "note": "已开新会话（历史文件保留在原处）"})
}

// ---------- 发消息（SSE 流式） ----------

// 并发保护：同一席位同时只跑一个 CLI 进程（避免会话文件写冲突）。
var seatLocks sync.Map // seat -> *sync.Mutex

func lockFor(seat string) *sync.Mutex {
	v, _ := seatLocks.LoadOrStore(seat, &sync.Mutex{})
	return v.(*sync.Mutex)
}

func (a *Server) sendStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, 405, "只支持 POST")
		return
	}
	var in struct {
		Seat   string   `json:"seat"`
		Text   string   `json:"text"`
		Model  string   `json:"model"`
		Effort string   `json:"effort"`
		Images []string `json:"images,omitempty"` // data:URL 图片（粘贴/拖拽）
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || strings.TrimSpace(in.Text) == "" {
		writeErr(w, 400, "text 不能为空")
		return
	}
	seat := in.Seat
	if seat == "" {
		seat = a.S.ActiveSeat()
	}
	m, ok := a.seatMeta(seat)
	if !ok {
		writeErr(w, 404, "席位不存在: "+seat)
		return
	}
	run := clibridge.For(m.CLI)
	if run == nil {
		writeErr(w, 400, "该 CLI 暂不支持在网页里对话: "+m.CLI)
		return
	}

	mu := lockFor(seat)
	if !mu.TryLock() {
		writeErr(w, 409, seat+" 正在执行上一条指令，请等它结束")
		return
	}
	defer mu.Unlock()

	st := a.loadState(seat, m)

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, 500, "服务端不支持流式")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")

	sse := func(ev string, v any) {
		b, _ := json.Marshal(v)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev, b)
		flusher.Flush()
	}

	sse("start", map[string]any{"seat": seat, "cli": m.CLI, "session_id": st.SessionID})

	// 流式回调：把 CLI 的增量文本一路推给前端
	// 图片附件：落盘 AttachDir，prompt 里给绝对路径（CLI 的读图能力走文件路径，
	// Claude/Codex/mcode 都能读本地图片；DSH 走消息内引用）
	prompt := in.Text
	if len(in.Images) > 0 {
		var paths []string
		for _, du := range in.Images {
			// data:image/png;base64,xxxx
			if len(du) > 5 && du[:5] == "data:" {
				meta := du[5:]
				ci := strings.Index(meta, ",")
				if ci <= 0 {
					continue
				}
				mt := meta[:ci] // image/png
				ext := ".png"
				if strings.Contains(mt, "jpeg") {
					ext = ".jpg"
				} else if strings.Contains(mt, "webp") {
					ext = ".webp"
				} else if strings.Contains(mt, "gif") {
					ext = ".gif"
				}
				b, err := base64.StdEncoding.DecodeString(meta[ci+1:])
				if err != nil || len(b) > 20<<20 {
					continue
				}
				fn := fmt.Sprintf("paste-%d%s", time.Now().UnixNano(), ext)
				fp := filepath.Join(a.AttachDir, fn)
				if err := os.WriteFile(fp, b, 0o644); err != nil {
					continue
				}
				paths = append(paths, fp)
			}
		}
		if len(paths) > 0 {
			prompt = in.Text + "\n\n[附图]\n" + strings.Join(paths, "\n")
		}
	}

	ev, err := run(r.Context(), prompt, st.SessionID, st.Cwd, clibridge.Opt{Model: in.Model, Effort: in.Effort, Token: a.SeatTokens[seat]}, func(delta string) {
		sse("delta", map[string]any{"text": delta})
	})
	if err != nil && st.SessionID != "" && strings.Contains(err.Error(), "Session workspace does not match") {
		// 旧会话的 workspace 与当前 cwd 对不上（历史遗留：继承的 PWD 没改，会话被记在 apihub 目录）
		// → 丢旧会话 id 开新会话重试一次（旧会话文件仍在磁盘，不删）
		st.SessionID = ""
		a.saveState(seat, st)
		ev, err = run(r.Context(), prompt, "", st.Cwd, clibridge.Opt{Model: in.Model, Effort: in.Effort, Token: a.SeatTokens[seat]}, func(delta string) {
			sse("delta", map[string]any{"text": delta})
		})
	}
	if err != nil {
		// 失败轮次落 chats 表：CLI 会话文件里没有这一轮，不落库的话「刷新一下错误就没了」
		meta, _ := json.Marshal(map[string]any{"stage": "fail", "err": err.Error(), "retry_text": in.Text})
		a.S.AddChat(seat, "assistant", err.Error(), "", "error", string(meta))
		sse("error", map[string]any{"message": err.Error()})
		return
	}
	// CLI 返回了新 session id 就记住（下次 resume 用它）
	if ev.SID != "" && ev.SID != st.SessionID {
		st.SessionID = ev.SID
		a.saveState(seat, st)
	}
	sse("done", map[string]any{
		"session_id": st.SessionID, "text": ev.Tail,
		"model": ev.Model, "in_tokens": ev.InTk, "out_tokens": ev.OutTk,
	})
}

// ---------- 附件 ----------

// fileList 列出允许上传/取用的目录。
func (a *Server) fileList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"dirs": []string{a.AttachDir}})
}

// fileServe 取附件（只允许 AttachDir 下的文件，防穿越）。
func (a *Server) fileServe(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if name == "" || strings.Contains(name, "..") || strings.Contains(name, "/") {
		writeErr(w, 400, "文件名不合法")
		return
	}
	p := a.AttachDir + "/" + name
	if _, err := os.Stat(p); err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	http.ServeFile(w, r, p)
}

// upload 收附件（multipart），存 AttachDir，返回可引用文件名。
// 前端把文件名拼进消息文本，CLI 端即可按绝对路径直接读。
func (a *Server) upload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, 405, "只支持 POST")
		return
	}
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		writeErr(w, 400, "解析上传失败: "+err.Error())
		return
	}
	files := r.MultipartForm.File["files"]
	type upOut struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
		Path string `json:"path"`
	}
	out := []upOut{}
	for _, fh := range files {
		// 防穿越：只取基名，加时间前缀避免重名
		base := filepath.Base(fh.Filename)
		base = strings.ReplaceAll(base, "/", "_")
		name := time.Now().Format("20060102-150405") + "-" + base
		dst := filepath.Join(a.AttachDir, name)
		src, err := fh.Open()
		if err != nil {
			writeErr(w, 500, "打开上传文件失败: "+err.Error())
			return
		}
		dstF, err := os.Create(dst)
		if err != nil {
			src.Close()
			writeErr(w, 500, "写文件失败: "+err.Error())
			return
		}
		n, _ := io.Copy(dstF, src)
		dstF.Close()
		src.Close()
		out = append(out, upOut{Name: name, Size: n, Path: dst})
	}
	writeJSON(w, 200, map[string]any{"ok": true, "files": out, "dir": a.AttachDir})
}

// ---------- 斜杠命令 ----------

// slashCommands 返回各 CLI 的官方斜杠命令（与设计稿同源，前端直接读）。
func (a *Server) slashCommands(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"commands": slashByCLI})
}

var slashByCLI = map[string][]map[string]any{
	"Claude Code": {
		{"c": "/model", "n": "切换模型", "d": "不填参数则打开选择器"},
		{"c": "/context", "n": "查看上下文占用", "d": "显示窗口里装了什么、花在哪"},
		{"c": "/compact", "n": "压缩上下文", "d": "可带重点，如 /compact 保留改动"},
		{"c": "/clear", "n": "清空会话重开", "d": "项目记忆保留"},
		{"c": "/rewind", "n": "回退到检查点", "d": "对话和代码一起回退"},
		{"c": "/agents", "n": "管理子智能体", "d": "列出、创建或编辑"},
		{"c": "/init", "n": "生成 CLAUDE.md", "d": "扫描代码库产出起步记忆"},
	},
	"Codex": {
		{"c": "/model", "n": "切换模型与推理档", "d": "如 /model gpt-6.2-sol --reasoning=high"},
		{"c": "/compact", "n": "压缩上下文省词元", "d": "长任务后保留要点"},
		{"c": "/status", "n": "查看当前状态", "d": "模型、权限、可写目录、用量"},
		{"c": "/plan", "n": "进入计划模式", "d": "先给方案再动手"},
		{"c": "/permissions", "n": "调整授权档", "d": "只读 / 自动"},
		{"c": "/mcp", "n": "列出 MCP 工具", "d": "加 verbose 看详情"},
		{"c": "/mention", "n": "引用文件到对话", "d": "把文件交给它看"},
		{"c": "/new", "n": "开新对话", "d": "干净上下文"},
	},
	"DSH": {
		{"c": "/model", "n": "切换模型", "d": ""},
		{"c": "/compact", "n": "压缩上下文", "d": ""},
		{"c": "/clear", "n": "清空会话", "d": ""},
	},
	"MiniMax CLI": {
		{"c": "/model", "n": "切换模型", "d": "仅 MiniMax 自家模型"},
		{"c": "/clear", "n": "清空会话", "d": ""},
	},
}

// ---------- 产物（会话 cwd 的文件，WebUI 直接看/下载）----------

// mustMeta 席位元数据（找不到返回零值）。
func (a *Server) mustMeta(seat string) SeatMeta {
	if m, ok := a.seatMeta(seat); ok {
		return m
	}
	return SeatMeta{}
}

// artifacts 列某席位工作目录的产物文件（按修改时间倒序）。
func (a *Server) artifacts(w http.ResponseWriter, r *http.Request) {
	seat := r.URL.Query().Get("seat")
	st := a.loadState(seat, a.mustMeta(seat))
	cwd := st.Cwd
	if cwd == "" {
		writeJSON(w, 200, map[string]any{"cwd": "", "items": []any{}})
		return
	}
	ents, err := os.ReadDir(cwd)
	if err != nil {
		writeJSON(w, 200, map[string]any{"cwd": cwd, "items": []any{}})
		return
	}
	type item struct {
		Name  string `json:"name"`
		Size  int64  `json:"size"`
		Dir   bool   `json:"dir"`
		MTime string `json:"mtime"`
	}
	var items []item
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, item{Name: e.Name(), Size: info.Size(), Dir: e.IsDir(),
			MTime: info.ModTime().Format("01-02 15:04")})
	}
	sort.Slice(items, func(i, j int) bool {
		// 目录在前，其余按修改时间倒序——产物一般是最新写的文件
		if items[i].Dir != items[j].Dir {
			return items[i].Dir
		}
		return items[i].MTime > items[j].MTime
	})
	if len(items) > 100 {
		items = items[:100]
	}
	writeJSON(w, 200, map[string]any{"cwd": cwd, "items": items})
}

// artifactGet 取单个产物：?seat=&name=&download=1
// 白名单安全：只允许 cwd 一层内的普通文件（路径穿越一律 403）。
func (a *Server) artifactGet(w http.ResponseWriter, r *http.Request) {
	seat := r.URL.Query().Get("seat")
	name := r.URL.Query().Get("name")
	if name == "" || strings.Contains(name, "/") || strings.Contains(name, "\\") ||
		strings.HasPrefix(name, ".") {
		writeErr(w, 403, "非法文件名")
		return
	}
	st := a.loadState(seat, a.mustMeta(seat))
	if st.Cwd == "" {
		writeErr(w, 404, "该席位无工作目录")
		return
	}
	fp := filepath.Join(st.Cwd, name)
	info, err := os.Stat(fp)
	if err != nil || info.IsDir() {
		writeErr(w, 404, "文件不存在")
		return
	}
	if info.Size() > 20<<20 {
		writeErr(w, 400, "文件超过 20MB，请到工作目录直接取")
		return
	}
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(name))
	} else {
		w.Header().Set("Content-Type", mimeText(name))
	}
	http.ServeFile(w, r, fp)
}

// mimeText 简易 MIME。
func mimeText(name string) string {
	switch {
	case strings.HasSuffix(name, ".png"):
		return "image/png"
	case strings.HasSuffix(name, ".jpg"), strings.HasSuffix(name, ".jpeg"):
		return "image/jpeg"
	case strings.HasSuffix(name, ".webp"):
		return "image/webp"
	case strings.HasSuffix(name, ".svg"):
		return "image/svg+xml"
	case strings.HasSuffix(name, ".html"):
		return "text/html; charset=utf-8"
	case strings.HasSuffix(name, ".json"):
		return "application/json"
	case strings.HasSuffix(name, ".mp4"):
		return "video/mp4"
	case strings.HasSuffix(name, ".mp3"), strings.HasSuffix(name, ".wav"):
		return "audio/mpeg"
	default:
		return "text/plain; charset=utf-8"
	}
}

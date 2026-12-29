package admin

import (
	"encoding/json"
	"net/http"
)

// 模型与思维档：模型下拉 = 枢纽模型池全量（统帅 2026-12-18 定：
// 接入枢纽即拥有所有模型，换模型/换 key 只改枢纽一处）。
// 思维档仍按各家 CLI 真实能力下发（实测）：
//   Claude Code  --effort low/medium/high/xhigh/max
//   Codex        -c model_reasoning_effort low/medium/high
//   DSH          无运行时档位，靠 --patch 覆盖层切模型，档位不支持
//   MiniMax CLI  例外不接枢纽；--effort 报"不支持 reasoning effort"

// Opt 一个可选项。
type Opt struct {
	V    string `json:"v"`              // 传给 CLI 的真实值
	N    string `json:"n"`              // 界面显示名
	D    string `json:"d,omitempty"`    // 说明
	Off  bool   `json:"off,omitempty"`  // true = 该 CLI 不支持，置灰
}

// CLICaps 某 CLI 的模型与思维档能力。
type CLICaps struct {
	Models     []Opt  `json:"models"`
	Efforts    []Opt  `json:"efforts"`
	ModelNote  string `json:"model_note,omitempty"`
	EffortNote string `json:"effort_note,omitempty"`
}

// capsFor 按 CLI 名给能力清单。模型 = 枢纽模型池；思维档按 CLI 能力。
func (a *Server) capsFor(cli string) CLICaps {
	switch cli {
	case "Claude Code":
		return CLICaps{
			Models: a.hubModels(),
			Efforts: []Opt{
				{V: "low", N: "低", D: "最快，适合简单改动"},
				{V: "medium", N: "中", D: "默认平衡"},
				{V: "high", N: "高", D: "复杂改动，多想几步"},
				{V: "xhigh", N: "很高", D: "难题，慢但深"},
				{V: "max", N: "最高", D: "最慢最贵"},
			},
		}
	case "Codex":
		return CLICaps{
			Models: a.hubModels(),
			Efforts: []Opt{
				{V: "low", N: "低", D: "少思考"},
				{V: "medium", N: "中", D: "默认"},
				{V: "high", N: "高", D: "多思考"},
			},
		}
	case "DSH":
		return CLICaps{
			Models:     a.hubModels(),
			Efforts:    []Opt{{N: "该 CLI 不支持运行时切档", Off: true}},
			EffortNote: "DSH 档位钉在 profile；模型切换由枢纽用 --patch 覆盖层实时完成",
		}
	case "MiniMax CLI":
		// 17号不接枢纽，但可在对话台选 mcode 自带的 MiniMax 官方模型（2026-12-18 统帅指令：
		// 「17号虽然不接入枢纽 但是你也要能选择模型啊 minimax 3.1 4 和dp三个模型呢」）。
		// 值 = mcode --model 要求的 <provider>/<model> 形式（三家都已实测可跑）。
		return CLICaps{
			Models: []Opt{
				{V: "custom_provider:minimax-cn-m31/MiniMax-M3.1-Flash", N: "MiniMax-M3.1-Flash", D: "MiniMax 官方 · 默认"},
				{V: "minimax/MiniMax-M4", N: "MiniMax-M4", D: "MiniMax 官方"},
				{V: "minimax/DeepSeek-Flash", N: "DeepSeek-Flash", D: "MiniMax 官方 · DeepSeek"},
			},
			Efforts:    []Opt{{N: "不支持", D: "mcode 明确报：该模型不支持 reasoning effort", Off: true}},
			ModelNote:  "17号不接枢纽，走 mcode 自带 MiniMax 官方模型（3.1 / 4 / dp）",
			EffortNote: "实测 mcode exec --effort 直接报\"does not support reasoning effort selection\"",
		}
	}
	return CLICaps{Models: []Opt{{N: "该 CLI 未接入", Off: true}}, Efforts: []Opt{{N: "不支持", Off: true}}}
}

// hubModels 枢纽模型池全量（enabled），作为所有已接入席位的模型下拉。
func (a *Server) hubModels() []Opt {
	ms, err := a.S.ListModels(false)
	if err != nil {
		return []Opt{{V: "", N: "跟随当前配置"}}
	}
	seen := map[string]bool{}
	out := []Opt{}
	for _, m := range ms {
		if !m.Enabled || seen[m.ModelID] {
			continue
		}
		seen[m.ModelID] = true
		n := m.DisplayName
		if n == "" {
			n = m.ModelID
		}
		d := "枢纽模型池"
		if m.ChannelName != "" {
			d = ""
		}
		out = append(out, Opt{V: m.ModelID, N: n, D: d})
	}
	if len(out) == 0 {
		out = append(out, Opt{V: "", N: "跟随当前配置"})
	}
	return out
}

// seatCaps 端点：返回某席位（按其 CLI）的模型与思维档选项。
func (a *Server) seatCaps(w http.ResponseWriter, r *http.Request) {
	seat := r.URL.Query().Get("seat")
	if seat == "" {
		seat = a.S.ActiveSeat()
	}
	m, ok := a.seatMeta(seat)
	if !ok {
		writeErr(w, 404, "席位不存在: "+seat)
		return
	}
	c := a.capsFor(m.CLI)
	writeJSON(w, 200, map[string]any{"seat": seat, "cli": m.CLI, "caps": c, "pref": a.seatPref(seat)})
}

// seatPref 席位已固化的模型/思维选择（选一次就记住：切席位 / 刷新 / 重启都不丢）。
type seatPref struct {
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
}

func (a *Server) seatPref(seat string) seatPref {
	var p seatPref
	if raw := a.S.Setting("pref." + seat); raw != "" {
		_ = json.Unmarshal([]byte(raw), &p)
	}
	return p
}

// seatPrefSet 保存席位固化的模型/思维选择（pref.<席位> 存 settings）。
func (a *Server) seatPrefSet(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, 405, "只支持 POST")
		return
	}
	var in struct {
		Seat   string `json:"seat"`
		Model  string `json:"model"`
		Effort string `json:"effort"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Seat == "" {
		writeErr(w, 400, "seat 必填")
		return
	}
	if _, ok := a.seatMeta(in.Seat); !ok {
		writeErr(w, 404, "席位不存在: "+in.Seat)
		return
	}
	if b, err := json.Marshal(seatPref{Model: in.Model, Effort: in.Effort}); err == nil {
		a.S.SetSetting("pref."+in.Seat, string(b))
	}
	// 选好的模型同步到席位条显示的 model（用下拉显示名，不用内部值）
	if m, ok := a.seatMeta(in.Seat); ok && in.Model != "" {
		for _, o := range a.capsFor(m.CLI).Models {
			if o.V == in.Model && o.N != "" {
				m.Model = o.N
				if b, err := json.Marshal(m); err == nil {
					a.S.SetSetting("seat."+in.Seat, string(b))
				}
				break
			}
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "seat": in.Seat, "model": in.Model, "effort": in.Effort})
}

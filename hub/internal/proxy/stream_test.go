package proxy

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// fakeDeps 测试用最小 Deps 实现。
type fakeDeps struct {
	model ModelRef
	usage []string
}

func (f *fakeDeps) AgentByToken(string) (int64, bool)    { return 1, true }
func (f *fakeDeps) AllowedModels(int64) ([]int64, bool)  { return nil, false }
func (f *fakeDeps) DefaultModelFor(int64) (int64, bool)  { return 0, false }
func (f *fakeDeps) FindModel(string) ([]ModelRef, error) { return []ModelRef{f.model}, nil }
func (f *fakeDeps) DecryptKey(string) (string, error)    { return "k", nil }
func (f *fakeDeps) RecordUsage(agentID int64, modelName string, channelID int64, p, c, lat, status int, errMsg string) {
	f.usage = append(f.usage, fmt.Sprintf("%d %d %d %s", p, c, status, errMsg))
}

// sseChunk 拼一个 openai-chat 流式块。
func sseChatChunk(ev any) string {
	b, _ := json.Marshal(ev)
	return "data: " + string(b) + "\n\n"
}

func chatTextStream(texts ...string) string {
	var b strings.Builder
	for _, t := range texts {
		b.WriteString(sseChatChunk(map[string]any{
			"choices": []any{map[string]any{"delta": map[string]any{"content": t}, "finish_reason": nil}},
		}))
	}
	b.WriteString(sseChatChunk(map[string]any{
		"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": "stop"}},
		"usage":   map[string]any{"prompt_tokens": 10, "completion_tokens": 4},
	}))
	b.WriteString("data: [DONE]\n\n")
	return b.String()
}

func newTestHandler(upstreamURL string) (*Handler, *fakeDeps) {
	d := &fakeDeps{model: ModelRef{
		ModelRowID: 1, ChannelID: 7, UpstreamID: "up-model", DisplayName: "up-model",
		Protocol: ProtoChat, BaseURL: upstreamURL, APIKeyEnc: "",
	}}
	return &Handler{D: d}, d
}

// 1) chat 上游 SSE → anthropic（/v1/messages stream）真流式翻译
func TestRelayChatStreamToAnthropic(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		io := map[string]any{}
		_ = io
		w.Write([]byte(chatTextStream("你", "好")))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"max_tokens":100,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	if rr.Code != 200 {
		t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
	}
	out := rr.Body.String()
	for _, want := range []string{"event: message_start", `"text_delta"`, `"text":"你"`, `"text":"好"`, "event: message_stop"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in output:\n%s", want, out)
		}
	}
}

// 2) chat 上游 SSE → responses（/v1/responses stream）真流式翻译
func TestRelayChatStreamToResponses(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.Write([]byte(chatTextStream("hello ", "codex")))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"input":"hi"}`
	req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeResponses(rr, req)

	if rr.Code != 200 {
		t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String())
	}
	out := rr.Body.String()
	for _, want := range []string{"event: response.created", "response.output_text.delta", "hello ", "codex", "response.completed", `"total_tokens"`} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in output:\n%s", want, out)
		}
	}
}

// 3) 空壳（HTTP 200、无正文无工具、0 token）重试一次后成功
func TestRelayChatStreamRetriesEmptyShell(t *testing.T) {
	n := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		if n == 1 {
			w.Write([]byte("data: [DONE]\n\n"))
			return
		}
		w.Write([]byte(chatTextStream("ok")))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"text":"ok"`) {
		t.Fatalf("expected retry to succeed: status=%d body=%s", rr.Code, rr.Body.String())
	}
	if n != 2 {
		t.Fatalf("expected 2 upstream calls, got %d", n)
	}
}

// 4) 空壳重试后仍空 → 502，绝不合成空成功
func TestRelayChatStreamEmptyShellFails(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	if rr.Code != 502 {
		t.Fatalf("expected 502, got %d body=%s", rr.Code, rr.Body.String())
	}
}

// 5) 上游 4xx 原样透传（状态码 + 错误信息）
func TestUpstream4xxPassthrough(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		w.Write([]byte(`{"error":{"message":"context length exceeded","type":"invalid_request_error"}}`))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	if rr.Code != 400 {
		t.Fatalf("expected 400 passthrough, got %d body=%s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "context length exceeded") {
		t.Fatalf("error message lost: %s", rr.Body.String())
	}
}

// 6) 工具调用流式翻译（anthropic tool_use 块）
func TestRelayChatStreamToolCallsToAnthropic(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(200)
		w.Write([]byte(sseChatChunk(map[string]any{
			"choices": []any{map[string]any{"delta": map[string]any{"tool_calls": []any{
				map[string]any{"index": 0, "id": "call_1", "function": map[string]any{"name": "shell", "arguments": `{"cmd":`}},
				map[string]any{"index": 0, "function": map[string]any{"arguments": `"ls"}`}},
			}}, "finish_reason": nil}},
		})))
		w.Write([]byte(sseChatChunk(map[string]any{
			"choices": []any{map[string]any{"delta": map[string]any{}, "finish_reason": "tool_calls"}},
		})))
		w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	out := rr.Body.String()
	for _, want := range []string{`"type":"tool_use"`, `"name":"shell"`, `{\"cmd\":`, `\"ls\"}`, `"stop_reason":"tool_use"`} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in output:\n%s", want, out)
		}
	}
}

// 7) 请求转换：统一结构 → Anthropic / Responses 的 tool_calls / tool 消息
func TestToAnthropicAndResponsesToolMessages(t *testing.T) {
	body := `{"model":"m","messages":[
		{"role":"user","content":"hi"},
		{"role":"assistant","content":"","tool_calls":[{"id":"c1","type":"function","function":{"name":"shell","arguments":"{\"cmd\":\"ls\"}"}}]},
		{"role":"tool","tool_call_id":"c1","content":"a.txt"}
	],"tools":[{"type":"function","function":{"name":"shell","description":"run","parameters":{"type":"object","properties":{"cmd":{"type":"string"}}}}}],"max_tokens":100}`
	u, err := ParseOpenAIChat([]byte(body))
	if err != nil {
		t.Fatal(err)
	}
	ab, err := u.ToAnthropic("m2")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(ab), `"tool_use"`) || !strings.Contains(string(ab), `"tool_result"`) || !strings.Contains(string(ab), `"input_schema"`) {
		t.Fatalf("anthropic conversion broken: %s", ab)
	}
	rb, err := u.ToResponses("m2")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rb), `"function_call"`) || !strings.Contains(string(rb), `"function_call_output"`) || !strings.Contains(string(rb), `"name":"shell"`) {
		t.Fatalf("responses conversion broken: %s", rb)
	}
}

// 8) 响应解析：responses / anthropic 上游的 text + tool_use 都不能丢
func TestParseUpstreamResponses(t *testing.T) {
	rb := `{"output":[{"type":"message","content":[{"type":"output_text","text":"hi"}]},{"type":"function_call","call_id":"c9","name":"shell","arguments":"{}"}],"usage":{"input_tokens":3,"output_tokens":2},"status":"completed"}`
	u, err := ParseResponsesResp([]byte(rb))
	if err != nil || u.Text != "hi" || !strings.Contains(string(u.ToolCalls), "c9") || u.PromptTk != 3 {
		t.Fatalf("responses resp parse broken: %+v err=%v", u, err)
	}
	ab := `{"content":[{"type":"text","text":"hello"},{"type":"tool_use","id":"tu1","name":"shell","input":{"cmd":"ls"}}],"stop_reason":"tool_use","usage":{"input_tokens":5,"output_tokens":7}}`
	a, err := ParseAnthropicResp([]byte(ab))
	if err != nil || a.Text != "hello" || !strings.Contains(string(a.ToolCalls), "tu1") || a.CompletionTk != 7 {
		t.Fatalf("anthropic resp parse broken: %+v err=%v", a, err)
	}
}

// 9) 上游流中途断开（已向客户端写出正文后 unexpected EOF）：
//    不能再伪造正常 message_stop，必须发 error 事件并把这次调用记为失败。
func TestRelayChatStreamMidStreamEOFEmitsError(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Content-Length", "999999")
		w.WriteHeader(200)
		w.Write([]byte(sseChatChunk(map[string]any{
			"choices": []any{map[string]any{"delta": map[string]any{"content": "半截回答"}, "finish_reason": nil}},
		})))
	}))
	defer up.Close()
	h, d := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	out := rr.Body.String()
	if !strings.Contains(out, "半截回答") || !strings.Contains(out, "event: error") {
		t.Fatalf("expected partial text + error frame, got:\n%s", out)
	}
	if strings.Contains(out, "message_stop") {
		t.Fatalf("must not fabricate message_stop after mid-stream EOF:\n%s", out)
	}
	if len(d.usage) == 0 || !strings.Contains(d.usage[len(d.usage)-1], "502") {
		t.Fatalf("expected failure usage record, got %v", d.usage)
	}
}

// 10) 上游流在首包前就断开（还没向客户端写过字节）：应重试，第二次成功。
func TestRelayChatStreamRetriesEarlyEOF(t *testing.T) {
	n := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			w.Header().Set("Content-Length", "1000")
			w.WriteHeader(200)
			return // 0 字节 + Content-Length 缺失 → unexpected EOF
		}
		w.WriteHeader(200)
		w.Write([]byte(chatTextStream("ok")))
	}))
	defer up.Close()
	h, _ := newTestHandler(up.URL)

	reqBody := `{"model":"up-model","stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(reqBody))
	req.Header.Set("Authorization", "Bearer t")
	rr := httptest.NewRecorder()
	h.ServeMessages(rr, req)

	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"text":"ok"`) {
		t.Fatalf("expected retry to succeed: status=%d body=%s", rr.Code, rr.Body.String())
	}
	if n != 2 {
		t.Fatalf("expected 2 upstream calls, got %d", n)
	}
}

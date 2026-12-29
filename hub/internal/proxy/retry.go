package proxy

import (
	"errors"
	"strings"
	"time"
)

// 上游瞬时故障重试节奏（2026-12-20 向量潮汐长上下文场景实测）：
// 503/429 几百毫秒即可恢复；504/响应头超时在 ~20 万 token 上下文下高频出现。
// 空壳（HTTP 200 无正文无工具 0 token）是分钟级抽风：2026-12-26 03:00-03:06
// 实测连续 9 次 502（每次渠道内 3 次重试仍空）、03:25 又 1 次，到 03:25 后才恢复。
// 空壳退避从 300/800/1500ms（3 次共 2.6s）加长到 500/1000/2000/4000/8000ms
// （5 次共 15.5s），提高抽风期内命中率；次数统一由 len(emptyShellDelays) 推导。
var (
	transientDelays  = []time.Duration{300 * time.Millisecond, 800 * time.Millisecond, 1500 * time.Millisecond}
	emptyShellDelays = []time.Duration{500 * time.Millisecond, 1 * time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second}
)

func backoffAt(delays []time.Duration, attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	if attempt >= len(delays) {
		return delays[len(delays)-1]
	}
	return delays[attempt]
}

func transientBackoff(attempt int) time.Duration { return backoffAt(transientDelays, attempt) }

func emptyShellBackoff(attempt int) time.Duration { return backoffAt(emptyShellDelays, attempt) }

// isTransientUpstreamErr 判断上游错误是否值得原样重试（同一请求重发）：
// 503（繁忙）、429（限流）、504（模型超时）、502（网关断连），
// 以及 HTTP/2 响应头超时。4xx（除 429）是请求本身有问题，不重试。
func isTransientUpstreamErr(err error) bool {
	if err == nil {
		return false
	}
	var ue *UpstreamError
	if errors.As(err, &ue) {
		switch ue.Status {
		case 429, 502, 503, 504:
			return true
		}
		return false
	}
	msg := err.Error()
	// 客户端主动取消（context canceled）不重试
	if strings.Contains(msg, "context canceled") {
		return false
	}
	if strings.Contains(msg, "timeout awaiting response headers") {
		return true
	}
	if strings.Contains(msg, "Client.Timeout exceeded") || strings.Contains(msg, "i/o timeout") {
		return true
	}
	// 2026-12-20 20:23 实测：长上下文请求 ~100s 后上游连接被掐，客户端读到
	// `Post "...": unexpected EOF`（响应头或响应体尚未读完）。连接层瞬断，值得重试。
	if strings.Contains(msg, "unexpected EOF") || strings.Contains(msg, "connection reset by peer") {
		return true
	}
	return false
}

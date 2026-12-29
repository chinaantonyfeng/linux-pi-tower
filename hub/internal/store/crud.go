package store

import (
	cryptorand "crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

// ---------- 实体 ----------

type Channel struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Protocol  string `json:"protocol"`
	BaseURL   string `json:"base_url"`
	APIKeyEnc string `json:"-"`
	HasKey    bool   `json:"has_key"`
	KeyFP     string `json:"key_fp,omitempty"` // key 指纹（前6后4），供人分辨用哪把 key
	Enabled   bool   `json:"enabled"`
	Priority  int    `json:"priority"`
	Note      string `json:"note"`
	CreatedAt string `json:"created_at"`
	Models    []Model `json:"models,omitempty"`
}

type Model struct {
	ID          int64  `json:"id"`
	ChannelID   int64  `json:"channel_id"`
	ModelID     string `json:"model_id"`
	DisplayName string `json:"display_name"`
	ContextLen  int    `json:"context_len"`
	Enabled     bool   `json:"enabled"`
	ChannelName string `json:"channel_name,omitempty"`
	ChannelProto string `json:"channel_protocol,omitempty"`
	BaseURL     string `json:"-"`
	APIKeyEnc   string `json:"-"`
}

type Agent struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Note      string `json:"note"`
	Enabled   bool   `json:"enabled"`
	CreatedAt string `json:"created_at"`
}

type Token struct {
	ID        int64  `json:"id"`
	AgentID   int64  `json:"agent_id"`
	AgentName string `json:"agent_name,omitempty"`
	TokenTail string `json:"token_tail"`
	Enabled   bool   `json:"enabled"`
	CreatedAt string `json:"created_at"`
	RevokedAt string `json:"revoked_at"`
}

// ---------- 渠道 ----------

func (s *Store) ListChannels() ([]Channel, error) {
	rows, err := s.db.Query(`SELECT id,name,protocol,base_url,api_key_enc,enabled,priority,note,created_at
		FROM channels ORDER BY priority, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Channel
	for rows.Next() {
		var c Channel
		var enc string
		if err := rows.Scan(&c.ID, &c.Name, &c.Protocol, &c.BaseURL, &enc, &c.Enabled, &c.Priority, &c.Note, &c.CreatedAt); err != nil {
			return nil, err
		}
		c.APIKeyEnc = enc
		c.HasKey = enc != ""
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) SaveChannel(c *Channel) error {
	if c.ID == 0 {
		res, err := s.db.Exec(`INSERT INTO channels(name,protocol,base_url,api_key_enc,enabled,priority,note,created_at)
			VALUES(?,?,?,?,?,?,?,?)`, c.Name, c.Protocol, c.BaseURL, c.APIKeyEnc, c.Enabled, c.Priority, c.Note, Now())
		if err != nil {
			return err
		}
		c.ID, _ = res.LastInsertId()
		return nil
	}
	_, err := s.db.Exec(`UPDATE channels SET name=?,protocol=?,base_url=?,api_key_enc=?,enabled=?,priority=?,note=? WHERE id=?`,
		c.Name, c.Protocol, c.BaseURL, c.APIKeyEnc, c.Enabled, c.Priority, c.Note, c.ID)
	return err
}

func (s *Store) DeleteChannel(id int64) error {
	_, err := s.db.Exec(`DELETE FROM channels WHERE id=?`, id)
	return err
}

// ---------- 模型 ----------

func (s *Store) ListModels(withChannel bool) ([]Model, error) {
	q := `SELECT m.id,m.channel_id,m.model_id,m.display_name,m.context_len,m.enabled
		FROM models m`
	if withChannel {
		q = `SELECT m.id,m.channel_id,m.model_id,m.display_name,m.context_len,m.enabled,c.name,c.protocol,c.base_url,c.api_key_enc,c.enabled
			FROM models m JOIN channels c ON c.id=m.channel_id ORDER BY c.priority, m.model_id`
	}
	rows, err := s.db.Query(q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Model
	for rows.Next() {
		var m Model
		if withChannel {
			var cname, cproto, curl, cenc string
			var cen bool
			if err := rows.Scan(&m.ID, &m.ChannelID, &m.ModelID, &m.DisplayName, &m.ContextLen, &m.Enabled,
				&cname, &cproto, &curl, &cenc, &cen); err != nil {
				return nil, err
			}
			m.ChannelName, m.ChannelProto, m.BaseURL, m.APIKeyEnc = cname, cproto, curl, cenc
			if !cen {
				m.Enabled = false
			}
		} else {
			if err := rows.Scan(&m.ID, &m.ChannelID, &m.ModelID, &m.DisplayName, &m.ContextLen, &m.Enabled); err != nil {
				return nil, err
			}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Store) SaveModel(m *Model) error {
	if m.ID == 0 {
		res, err := s.db.Exec(`INSERT INTO models(channel_id,model_id,display_name,context_len,enabled) VALUES(?,?,?,?,?)`,
			m.ChannelID, m.ModelID, m.DisplayName, m.ContextLen, m.Enabled)
		if err != nil {
			return err
		}
		m.ID, _ = res.LastInsertId()
		return nil
	}
	_, err := s.db.Exec(`UPDATE models SET channel_id=?,model_id=?,display_name=?,context_len=?,enabled=? WHERE id=?`,
		m.ChannelID, m.ModelID, m.DisplayName, m.ContextLen, m.Enabled, m.ID)
	return err
}

func (s *Store) DeleteModel(id int64) error {
	_, err := s.db.Exec(`DELETE FROM models WHERE id=?`, id)
	return err
}

// FindModelsByName 按上游模型名查可用模型（供转选用）。
func (s *Store) FindModelsByName(name string) ([]Model, error) {
	rows, err := s.db.Query(`SELECT m.id,m.channel_id,m.model_id,m.display_name,m.context_len,m.enabled,
		c.name,c.protocol,c.base_url,c.api_key_enc,c.priority
		FROM models m JOIN channels c ON c.id=m.channel_id
		WHERE m.model_id=? AND m.enabled=1 AND c.enabled=1 ORDER BY c.priority, c.id`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Model
	for rows.Next() {
		var m Model
		var pri int
		if err := rows.Scan(&m.ID, &m.ChannelID, &m.ModelID, &m.DisplayName, &m.ContextLen, &m.Enabled,
			&m.ChannelName, &m.ChannelProto, &m.BaseURL, &m.APIKeyEnc, &pri); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// FindModelByDisplay 允许客户端用显示名或上游名。
func (s *Store) FindModelByDisplay(name string) ([]Model, error) {
	if ms, err := s.FindModelsByName(name); err == nil && len(ms) > 0 {
		return ms, nil
	}
	rows, err := s.db.Query(`SELECT m.id,m.channel_id,m.model_id,m.display_name,m.context_len,m.enabled,
		c.name,c.protocol,c.base_url,c.api_key_enc,c.priority
		FROM models m JOIN channels c ON c.id=m.channel_id
		WHERE m.display_name=? AND m.enabled=1 AND c.enabled=1 ORDER BY c.priority, c.id`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Model
	for rows.Next() {
		var m Model
		var pri int
		if err := rows.Scan(&m.ID, &m.ChannelID, &m.ModelID, &m.DisplayName, &m.ContextLen, &m.Enabled,
			&m.ChannelName, &m.ChannelProto, &m.BaseURL, &m.APIKeyEnc, &pri); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ---------- 席位 ----------

func (s *Store) ListAgents() ([]Agent, error) {
	rows, err := s.db.Query(`SELECT id,name,note,enabled,created_at FROM agents ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Agent
	for rows.Next() {
		var a Agent
		if err := rows.Scan(&a.ID, &a.Name, &a.Note, &a.Enabled, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) SaveAgent(a *Agent) error {
	if a.ID == 0 {
		res, err := s.db.Exec(`INSERT INTO agents(name,note,enabled,created_at) VALUES(?,?,?,?)`,
			a.Name, a.Note, a.Enabled, Now())
		if err != nil {
			return err
		}
		a.ID, _ = res.LastInsertId()
		return nil
	}
	_, err := s.db.Exec(`UPDATE agents SET name=?,note=?,enabled=? WHERE id=?`, a.Name, a.Note, a.Enabled, a.ID)
	return err
}

func (s *Store) DeleteAgent(id int64) error {
	_, err := s.db.Exec(`DELETE FROM agents WHERE id=?`, id)
	return err
}

// ---------- 令牌 ----------

func hashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

// NewToken 为新席位生成令牌，返回明文（只此一次）。
func (s *Store) NewToken(agentID int64) (string, error) {
	b := make([]byte, 24)
	if _, err := cryptorand.Read(b); err != nil {
		return "", err
	}
	plain := "zh-" + hex.EncodeToString(b)[:40]
	h := hashToken(plain)
	tail := plain[len(plain)-8:]
	_, err := s.db.Exec(`INSERT INTO tokens(agent_id, token_hash, token_tail, enabled, created_at)
		VALUES(?,?,?,1,?)`, agentID, h, tail, Now())
	if err != nil {
		return "", err
	}
	return plain, nil
}

func (s *Store) ListTokens() ([]Token, error) {
	// 只列有效令牌；已吊销的不再显示（避免列表里一堆历史垃圾）
	rows, err := s.db.Query(`SELECT t.id,t.agent_id,a.name,t.token_tail,t.enabled,t.created_at,COALESCE(t.revoked_at,'')
		FROM tokens t JOIN agents a ON a.id=t.agent_id WHERE t.enabled=1 ORDER BY t.agent_id, t.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Token
	for rows.Next() {
		var t Token
		if err := rows.Scan(&t.ID, &t.AgentID, &t.AgentName, &t.TokenTail, &t.Enabled, &t.CreatedAt, &t.RevokedAt); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) RevokeToken(id int64) error {
	_, err := s.db.Exec(`UPDATE tokens SET enabled=0, revoked_at=? WHERE id=?`, Now(), id)
	return err
}

// AgentByToken 用明文令牌查席位。
func (s *Store) AgentByToken(plain string) (int64, bool) {
	var aid int64
	var en bool
	err := s.db.QueryRow(`SELECT agent_id, enabled FROM tokens WHERE token_hash=?`, hashToken(plain)).Scan(&aid, &en)
	if err != nil || !en {
		return 0, false
	}
	return aid, true
}

// ---------- 席位-模型 ACL ----------

func (s *Store) ListACL() (map[int64][]int64, error) {
	rows, err := s.db.Query(`SELECT agent_id, model_id FROM agent_models`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]int64{}
	for rows.Next() {
		var a, m int64
		if err := rows.Scan(&a, &m); err != nil {
			return nil, err
		}
		out[a] = append(out[a], m)
	}
	return out, rows.Err()
}

// SetACL 覆盖式设置某席位的可用模型。
func (s *Store) SetACL(agentID int64, modelIDs []int64, defaultModelID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM agent_models WHERE agent_id=?`, agentID); err != nil {
		return err
	}
	for _, mid := range modelIDs {
		isDef := 0
		if mid == defaultModelID {
			isDef = 1
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO agent_models(agent_id,model_id,is_default) VALUES(?,?,?)`,
			agentID, mid, isDef); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// AllowedModels 返回某席位可用模型 ID 列表；空表示未设 ACL（默认全可用）。
func (s *Store) AllowedModels(agentID int64) ([]int64, bool) {
	rows, err := s.db.Query(`SELECT model_id FROM agent_models WHERE agent_id=?`, agentID)
	if err != nil {
		return nil, false
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, false
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil, false // 未设 ACL
	}
	return ids, true
}

func (s *Store) DefaultModelFor(agentID int64) (int64, bool) {
	var mid int64
	err := s.db.QueryRow(`SELECT model_id FROM agent_models WHERE agent_id=? AND is_default=1 LIMIT 1`, agentID).Scan(&mid)
	if err != nil {
		return 0, false
	}
	return mid, true
}

// ---------- 用量 ----------

type UsageRow struct {
	TS           string `json:"ts"`
	AgentID      int64  `json:"agent_id"`
	AgentName    string `json:"agent_name,omitempty"`
	ModelName    string `json:"model_name"`
	ChannelID    int64  `json:"channel_id"`
	PromptTk     int    `json:"prompt_tk"`
	CompletionTk int    `json:"completion_tk"`
	LatencyMs    int    `json:"latency_ms"`
	Status       int    `json:"status"`
	ErrMsg       string `json:"err_msg"`
}

func (s *Store) RecordUsage(u *UsageRow) {
	s.db.Exec(`INSERT INTO usage(ts,agent_id,model_name,channel_id,prompt_tk,completion_tk,latency_ms,status,err_msg)
		VALUES(?,?,?,?,?,?,?,?,?)`, Now(), u.AgentID, u.ModelName, u.ChannelID, u.PromptTk, u.CompletionTk, u.LatencyMs, u.Status, u.ErrMsg)
}

type UsageStat struct {
	AgentName string `json:"agent_name"`
	ModelName string `json:"model_name"`
	Requests  int    `json:"requests"`
	PromptTk  int    `json:"prompt_tk"`
	CompletionTk int `json:"completion_tk"`
	Errors    int    `json:"errors"`
}

func (s *Store) UsageStats(limit int) ([]UsageStat, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT COALESCE(a.name,'?') AS an, u.model_name,
		COUNT(*), SUM(u.prompt_tk), SUM(u.completion_tk),
		SUM(CASE WHEN u.status>=400 THEN 1 ELSE 0 END)
		FROM usage u LEFT JOIN agents a ON a.id=u.agent_id
		GROUP BY u.agent_id, u.model_name ORDER BY COUNT(*) DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UsageStat
	for rows.Next() {
		var st UsageStat
		var pt, ct sql.NullInt64
		if err := rows.Scan(&st.AgentName, &st.ModelName, &st.Requests, &pt, &ct, &st.Errors); err != nil {
			return nil, err
		}
		st.PromptTk, st.CompletionTk = int(pt.Int64), int(ct.Int64)
		out = append(out, st)
	}
	return out, rows.Err()
}

func (s *Store) UsageRecent(limit int) ([]UsageRow, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`SELECT u.ts, u.agent_id, COALESCE(a.name,'?'), u.model_name, u.channel_id,
		u.prompt_tk, u.completion_tk, u.latency_ms, u.status, u.err_msg
		FROM usage u LEFT JOIN agents a ON a.id=u.agent_id ORDER BY u.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UsageRow
	for rows.Next() {
		var u UsageRow
		if err := rows.Scan(&u.TS, &u.AgentID, &u.AgentName, &u.ModelName, &u.ChannelID,
			&u.PromptTk, &u.CompletionTk, &u.LatencyMs, &u.Status, &u.ErrMsg); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// ---------- 用量汇总（按时间范围 / 按席位 / 按模型） ----------

type UsageKPIs struct {
	Requests     int     `json:"requests"`
	Errors       int     `json:"errors"`
	SuccessRate  float64 `json:"success_rate"`
	PromptTk     int     `json:"prompt_tk"`
	CompletionTk int     `json:"completion_tk"`
	AvgLatencyMs int     `json:"avg_latency_ms"`
}

type UsageSeatStat struct {
	AgentID      int64  `json:"agent_id"`
	AgentName    string `json:"agent_name"`
	Requests     int    `json:"requests"`
	Errors       int    `json:"errors"`
	PromptTk     int    `json:"prompt_tk"`
	CompletionTk int    `json:"completion_tk"`
	AvgLatencyMs int    `json:"avg_latency_ms"`
	TopModel     string `json:"top_model"`
	LastTs       string `json:"last_ts"`
}

type UsageModelStat struct {
	ModelName    string `json:"model_name"`
	Requests     int    `json:"requests"`
	Errors       int    `json:"errors"`
	PromptTk     int    `json:"prompt_tk"`
	CompletionTk int    `json:"completion_tk"`
	AvgLatencyMs int    `json:"avg_latency_ms"`
}

type UsageTrendPoint struct {
	Key          string `json:"key"`
	Label        string `json:"label"`
	Requests     int    `json:"requests"`
	Errors       int    `json:"errors"`
	PromptTk     int    `json:"prompt_tk"`
	CompletionTk int    `json:"completion_tk"`
}

type UsageSummary struct {
	Scope     string            `json:"scope"`
	Since     string            `json:"since"`
	Label     string            `json:"label"`
	KPIs      UsageKPIs         `json:"kpis"`
	Seats     []UsageSeatStat   `json:"seats"`
	Models    []UsageModelStat  `json:"models"`
	Recent    []UsageRow        `json:"recent"`
	Trend     []UsageTrendPoint `json:"trend"`
	TrendUnit string            `json:"trend_unit"`
}

// usageScope 返回时间范围的起点（本地时间，与 usage.ts 同一格式）与展示名；空串表示不限。
func usageScope(scope string) (since, label string) {
	now := time.Now()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	switch scope {
	case "7d":
		return day.AddDate(0, 0, -6).Format("2006-01-02 15:04:05"), "近 7 天"
	case "30d":
		return day.AddDate(0, 0, -29).Format("2006-01-02 15:04:05"), "近 30 天"
	case "all":
		return "", "累计"
	default:
		return day.Format("2006-01-02 15:04:05"), "今日"
	}
}

// UsageSummary 一次取齐某时间范围的 KPI / 按席位 / 按模型 / 最近事件。
func (s *Store) UsageSummary(scope string) (*UsageSummary, error) {
	if scope != "7d" && scope != "30d" && scope != "all" {
		scope = "today"
	}
	since, label := usageScope(scope)
	out := &UsageSummary{Scope: scope, Since: since, Label: label}
	where := ""
	var args []any
	if since != "" {
		where = " WHERE u.ts >= ?"
		args = append(args, since)
	}

	// ① KPI 总览
	{
		q := `SELECT COUNT(*), COALESCE(SUM(CASE WHEN u.status>=400 THEN 1 ELSE 0 END),0),
			COALESCE(SUM(u.prompt_tk),0), COALESCE(SUM(u.completion_tk),0),
			COALESCE(CAST(AVG(u.latency_ms) AS INTEGER),0) FROM usage u` + where
		var k UsageKPIs
		if err := s.db.QueryRow(q, args...).Scan(&k.Requests, &k.Errors, &k.PromptTk, &k.CompletionTk, &k.AvgLatencyMs); err != nil {
			return nil, err
		}
		if k.Requests > 0 {
			k.SuccessRate = float64(k.Requests-k.Errors) / float64(k.Requests) * 100
		}
		out.KPIs = k
	}

	// ② 每个席位的主模型（用得最多的那个）
	topModel := map[int64]string{}
	{
		q := `SELECT u.agent_id, u.model_name, COUNT(*) AS c FROM usage u` + where +
			` GROUP BY u.agent_id, u.model_name ORDER BY c DESC, u.model_name`
		rows, err := s.db.Query(q, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var aid int64
			var mn string
			var c int
			if err := rows.Scan(&aid, &mn, &c); err != nil {
				rows.Close()
				return nil, err
			}
			if _, ok := topModel[aid]; !ok {
				topModel[aid] = mn
			}
		}
		rows.Close()
	}

	// ③ 按席位（LEFT JOIN 含零用量席位；since 为空串时 ts>='' 恒真＝不限）
	{
		q := `SELECT a.id, a.name, COUNT(u.id),
			COALESCE(SUM(CASE WHEN u.status>=400 THEN 1 ELSE 0 END),0),
			COALESCE(SUM(u.prompt_tk),0), COALESCE(SUM(u.completion_tk),0),
			COALESCE(CAST(AVG(u.latency_ms) AS INTEGER),0),
			COALESCE(MAX(u.ts),'')
			FROM agents a LEFT JOIN usage u ON u.agent_id = a.id AND u.ts >= ?
			GROUP BY a.id, a.name ORDER BY COUNT(u.id) DESC, a.id`
		rows, err := s.db.Query(q, since)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var st UsageSeatStat
			if err := rows.Scan(&st.AgentID, &st.AgentName, &st.Requests, &st.Errors,
				&st.PromptTk, &st.CompletionTk, &st.AvgLatencyMs, &st.LastTs); err != nil {
				rows.Close()
				return nil, err
			}
			st.TopModel = topModel[st.AgentID]
			out.Seats = append(out.Seats, st)
		}
		rows.Close()
	}

	// ④ 按模型（前 20 个）
	{
		q := `SELECT u.model_name, COUNT(*),
			COALESCE(SUM(CASE WHEN u.status>=400 THEN 1 ELSE 0 END),0),
			COALESCE(SUM(u.prompt_tk),0), COALESCE(SUM(u.completion_tk),0),
			COALESCE(CAST(AVG(u.latency_ms) AS INTEGER),0)
			FROM usage u` + where + ` GROUP BY u.model_name ORDER BY COUNT(*) DESC LIMIT 20`
		rows, err := s.db.Query(q, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var m UsageModelStat
			if err := rows.Scan(&m.ModelName, &m.Requests, &m.Errors, &m.PromptTk, &m.CompletionTk, &m.AvgLatencyMs); err != nil {
				rows.Close()
				return nil, err
			}
			out.Models = append(out.Models, m)
		}
		rows.Close()
	}

	// ⑤ 最近事件（同范围，最多 40 条）
	rc, err := s.UsageRecentScope(40, since)
	if err != nil {
		return nil, err
	}
	out.Recent = rc

	// ⑥ 趋势（按时间桶聚合；缺失桶补 0）
	tr, unit, err := s.UsageTrend(scope, since)
	if err != nil {
		return nil, err
	}
	out.Trend = tr
	out.TrendUnit = unit

	return out, nil
}

// UsageTrend 按时间桶聚合用量（today=24 小时桶；7d/30d=按天；all=按天，跨度 >120 天改按周）。
// 返回的桶按时间升序，且补齐无数据的桶（全 0），供前端画趋势图。
func (s *Store) UsageTrend(scope, since string) ([]UsageTrendPoint, string, error) {
	now := time.Now()
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	unit := "day"
	groupExpr := "substr(u.ts,1,10)"
	var keys, labels []string
	switch scope {
	case "today":
		unit = "hour"
		groupExpr = "substr(u.ts,1,13)"
		for i := 0; i < 24; i++ {
			t := day.Add(time.Duration(i) * time.Hour)
			keys = append(keys, t.Format("2006-01-02 15"))
			labels = append(labels, fmt.Sprintf("%02d", i))
		}
	case "7d":
		for i := 6; i >= 0; i-- {
			t := day.AddDate(0, 0, -i)
			keys = append(keys, t.Format("2006-01-02"))
			labels = append(labels, t.Format("01-02"))
		}
	case "30d":
		for i := 29; i >= 0; i-- {
			t := day.AddDate(0, 0, -i)
			keys = append(keys, t.Format("2006-01-02"))
			labels = append(labels, t.Format("01-02"))
		}
	case "all":
		var minTs sql.NullString
		s.db.QueryRow(`SELECT MIN(ts) FROM usage`).Scan(&minTs)
		start := day
		if minTs.Valid && len(minTs.String) >= 10 {
			if t, err := time.ParseInLocation("2006-01-02 15:04:05", minTs.String, now.Location()); err == nil {
				start = time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, now.Location())
			}
		}
		days := int(day.Sub(start).Hours()/24) + 1
		if days > 120 {
			unit = "week"
			wd := int(start.Weekday())
			if wd == 0 {
				wd = 7
			}
			cur := start.AddDate(0, 0, -(wd - 1))
			for !cur.After(day) {
				keys = append(keys, cur.Format("2006-01-02"))
				labels = append(labels, cur.Format("01-02"))
				cur = cur.AddDate(0, 0, 7)
			}
		} else {
			for t := start; !t.After(day); t = t.AddDate(0, 0, 1) {
				keys = append(keys, t.Format("2006-01-02"))
				labels = append(labels, t.Format("01-02"))
			}
		}
	}

	where := ""
	var args []any
	if since != "" {
		where = " WHERE u.ts >= ?"
		args = append(args, since)
	}
	q := `SELECT ` + groupExpr + ` AS k, COUNT(*),
		COALESCE(SUM(CASE WHEN u.status>=400 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(u.prompt_tk),0), COALESCE(SUM(u.completion_tk),0)
		FROM usage u` + where + ` GROUP BY k`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, unit, err
	}
	defer rows.Close()
	agg := map[string]UsageTrendPoint{}
	for rows.Next() {
		var p UsageTrendPoint
		if err := rows.Scan(&p.Key, &p.Requests, &p.Errors, &p.PromptTk, &p.CompletionTk); err != nil {
			return nil, unit, err
		}
		if unit == "week" {
			if t, err := time.ParseInLocation("2006-01-02 15:04:05", p.Key+" 00:00:00", now.Location()); err == nil {
				wd := int(t.Weekday())
				if wd == 0 {
					wd = 7
				}
				p.Key = t.AddDate(0, 0, -(wd - 1)).Format("2006-01-02")
			}
		}
		old := agg[p.Key]
		old.Requests += p.Requests
		old.Errors += p.Errors
		old.PromptTk += p.PromptTk
		old.CompletionTk += p.CompletionTk
		agg[p.Key] = old
	}
	if err := rows.Err(); err != nil {
		return nil, unit, err
	}
	out := make([]UsageTrendPoint, 0, len(keys))
	for i, k := range keys {
		p := agg[k]
		p.Key = k
		p.Label = labels[i]
		out = append(out, p)
	}
	return out, unit, nil
}

// UsageRecentScope 最近 N 条用量记录（可按 since 过滤；since 空串=不限）。
func (s *Store) UsageRecentScope(limit int, since string) ([]UsageRow, error) {
	if limit <= 0 {
		limit = 100
	}
	q := `SELECT u.ts, u.agent_id, COALESCE(a.name,'?'), u.model_name, u.channel_id,
		u.prompt_tk, u.completion_tk, u.latency_ms, u.status, u.err_msg
		FROM usage u LEFT JOIN agents a ON a.id=u.agent_id`
	var args []any
	if since != "" {
		q += ` WHERE u.ts >= ?`
		args = append(args, since)
	}
	q += ` ORDER BY u.id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UsageRow
	for rows.Next() {
		var u UsageRow
		if err := rows.Scan(&u.TS, &u.AgentID, &u.AgentName, &u.ModelName, &u.ChannelID,
			&u.PromptTk, &u.CompletionTk, &u.LatencyMs, &u.Status, &u.ErrMsg); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// Setting 读写简单键值。
func (s *Store) Setting(key string) string {
	var v string
	s.db.QueryRow(`SELECT value FROM settings WHERE key=?`, key).Scan(&v)
	return v
}

func (s *Store) SetSetting(key, value string) error {
	_, err := s.db.Exec(`INSERT INTO settings(key,value) VALUES(?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
	return err
}

// EnsureSeed 首次启动灌入默认席位名（不覆盖已有）。
func (s *Store) EnsureSeed(names []string) {
	for _, n := range names {
		var cnt int
		s.db.QueryRow(`SELECT COUNT(*) FROM agents WHERE name=?`, n).Scan(&cnt)
		if cnt == 0 {
			s.db.Exec(`INSERT INTO agents(name,note,enabled,created_at) VALUES(?,?,1,?)`, n, "预置", Now())
		}
	}
}

// ---------- 对话会话（服务端存储，CLI 页与 WebUI 共读） ----------

// ChatRow 一条对话消息。
type ChatRow struct {
	ID        int64  `json:"id"`
	Agent     string `json:"agent"`
	Role      string `json:"role"` // user | ai
	Content   string `json:"content"`
	Model     string `json:"model"`
	Status    string `json:"status"`
	Meta      string `json:"meta"`
	CreatedAt string `json:"created_at"`
}

// AddChat 落一条消息。
func (s *Store) AddChat(agent, role, content, model, status, meta string) (int64, error) {
	r, err := s.db.Exec(`INSERT INTO chats(agent,role,content,model,status,meta,created_at)
		VALUES(?,?,?,?,?,?,?)`, agent, role, content, model, status, meta, Now())
	if err != nil {
		return 0, err
	}
	return r.LastInsertId()
}

// UpdateChatMeta 补写 AI 回复的元信息（词元/耗时）。
func (s *Store) UpdateChatMeta(id int64, content, status, meta string) {
	s.db.Exec(`UPDATE chats SET content=?, status=?, meta=? WHERE id=?`, content, status, meta, id)
}

// ListChats 某席位的全部消息（按时间正序）。
func (s *Store) ListChats(agent string, limit int) ([]ChatRow, error) {
	if limit <= 0 {
		limit = 500
	}
	rows, err := s.db.Query(`SELECT id,agent,role,content,model,status,meta,created_at
		FROM chats WHERE agent=? ORDER BY id DESC LIMIT ?`, agent, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChatRow{}
	for rows.Next() {
		var c ChatRow
		if err := rows.Scan(&c.ID, &c.Agent, &c.Role, &c.Content, &c.Model, &c.Status, &c.Meta, &c.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	// 反转成正序
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

// ClearChats 清空某席位会话（同时清 CLI 续接 id，新开一轮）。
func (s *Store) ClearChats(agent string) {
	s.db.Exec(`DELETE FROM chats WHERE agent=?`, agent)
	s.db.Exec(`DELETE FROM cli_sessions WHERE agent=?`, agent)
}

// SetCLISession 记录某席位当前 CLI 会话续接 id。
func (s *Store) SetCLISession(agent, sid string) {
	s.db.Exec(`INSERT INTO cli_sessions(agent,session_id,updated_at) VALUES(?,?,?)
		ON CONFLICT(agent) DO UPDATE SET session_id=excluded.session_id, updated_at=excluded.updated_at`,
		agent, sid, Now())
}

// CLISession 读某席位的 CLI 会话续接 id。
func (s *Store) CLISession(agent string) string {
	var sid string
	s.db.QueryRow(`SELECT session_id FROM cli_sessions WHERE agent=?`, agent).Scan(&sid)
	return sid
}

// ActiveSeat 当前激活席位（服务端单份状态，CLI 页与 WebUI 同步）。
func (s *Store) ActiveSeat() string {
	v := s.Setting("active_seat")
	if v != "" {
		return v
	}
	// 没有设置过：用第一个 agent 名（空库时为空串）
	var name string
	s.db.QueryRow(`SELECT name FROM agents ORDER BY id LIMIT 1`).Scan(&name)
	return name
}

// SetActiveSeat 切换激活席位。
func (s *Store) SetActiveSeat(name string) {
	s.SetSetting("active_seat", name)
}

// ---------- 账号（PBKDF2 式迭代哈希，不存明文） ----------

// hashPass 迭代 SHA256（salt + 密码 × 120000 轮），够挡彩虹表与暴力破解。
func hashPass(salt, pass string, rounds int) string {
	h := sha256.Sum256([]byte(salt + pass))
	for i := 1; i < rounds; i++ {
		h = sha256.Sum256(append(h[:], []byte(salt)...))
	}
	return hex.EncodeToString(h[:])
}

// EnsureUser 首次启动建账号（已存在则不覆盖密码）。
func (s *Store) EnsureUser(username, password string) {
	var cnt int
	s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE username=?`, username).Scan(&cnt)
	if cnt > 0 {
		return
	}
	salt := randHex(16)
	hash := hashPass(salt, password, 120000)
	s.db.Exec(`INSERT INTO users(username,pass_hash,salt,enabled,created_at) VALUES(?,?,?,1,?)`,
		username, hash, salt, Now())
}

// CheckUser 校验账号密码；成功返回 true。
func (s *Store) CheckUser(username, password string) bool {
	var hash, salt string
	var enabled int
	if err := s.db.QueryRow(`SELECT pass_hash,salt,enabled FROM users WHERE username=?`, username).
		Scan(&hash, &salt, &enabled); err != nil {
		return false
	}
	if enabled != 1 {
		return false
	}
	got := hashPass(salt, password, 120000)
	return subtle.ConstantTimeCompare([]byte(got), []byte(hash)) == 1
}

// SetPassword 改密码（改完旧登录会话全部失效由调用方清理）。
func (s *Store) SetPassword(username, password string) error {
	salt := randHex(16)
	hash := hashPass(salt, password, 120000)
	_, err := s.db.Exec(`UPDATE users SET pass_hash=?,salt=? WHERE username=?`, hash, salt, username)
	return err
}

// HasUsers 是否已有账号。
func (s *Store) HasUsers() bool {
	var cnt int
	s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&cnt)
	return cnt > 0
}

// NewSession 发登录令牌（7 天）。
func (s *Store) NewSession(username string) (string, error) {
	tok := randHex(32)
	exp := time.Now().Add(7 * 24 * time.Hour).Format("2006-01-02 15:04:05")
	_, err := s.db.Exec(`INSERT INTO sessions(token,username,expires_at,created_at) VALUES(?,?,?,?)`,
		tok, username, exp, Now())
	return tok, err
}

// ValidSession 校验登录令牌（未过期）。
func (s *Store) ValidSession(token string) (string, bool) {
	if token == "" {
		return "", false
	}
	var username, exp string
	if err := s.db.QueryRow(`SELECT username,expires_at FROM sessions WHERE token=?`, token).
		Scan(&username, &exp); err != nil {
		return "", false
	}
	now := Now()
	if exp < now { // 字符串比较即可（同格式）
		s.DropSession(token)
		return "", false
	}
	return username, true
}

// DropSession 登出。
func (s *Store) DropSession(token string) {
	s.db.Exec(`DELETE FROM sessions WHERE token=?`, token)
}

// DropAllSessions 清空某账号全部登录（改密码后调用）。
func (s *Store) DropAllSessions(username string) {
	s.db.Exec(`DELETE FROM sessions WHERE username=?`, username)
}

// PurgeExpiredSessions 清理过期登录。
func (s *Store) PurgeExpiredSessions() {
	s.db.Exec(`DELETE FROM sessions WHERE expires_at < ?`, Now())
}

// randHex 随机十六进制串。
func randHex(n int) string {
	b := make([]byte, n)
	if _, err := cryptorand.Read(b); err != nil {
		return ""
	}
	return hex.EncodeToString(b)
}

// String 便于日志。
func (c Channel) String() string {
	return fmt.Sprintf("%s(%s,%s)", c.Name, c.Protocol, c.BaseURL)
}

// NormalizeProtocol 归一化协议名。
func NormalizeProtocol(p string) string {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case "openai", "openai-chat", "chat", "chat-completions", "openai-completions":
		return "openai-chat"
	case "responses", "openai-responses":
		return "openai-responses"
	case "anthropic", "claude", "anthropic-messages":
		return "anthropic"
	case "gemini", "google", "generative-ai":
		return "gemini"
	}
	return ""
}

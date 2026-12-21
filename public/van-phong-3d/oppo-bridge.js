/**
 * Static Bridge cho Văn Phòng Ảo 3D (OPPO Đồng Tháp AI) chạy online trên GitHub Pages & điện thoại.
 * Không cần server.js trên máy Mac: tự đọc dữ liệu thật từ ../data/*.json và cấp cho các màn hình
 * /state, /events, /docs, /tongquan, /hopthu, /perf.
 */
(function () {
  const DATA_FILES = [
    'truong-nhom',
    'so-ban',
    'bao-cao-tong',
    'danh-gia-shop',
    'ton-kho',
    'tiktok',
    'truyen-thong-training',
    'lich-doi-ngu',
  ];

  const ROSTER = [
    { key: 'ceo', name: 'Sếp Việt Thái', role: 'Chủ văn phòng', platform: 'human', room: 'ceo', ceo: true },
    { key: 'c-leadSale', name: 'Trưởng nhóm SALE', role: 'Chỉ huy Agent 1·2·3·4', platform: 'claude', room: 'manager', fileKey: 'truong-nhom', sub: 'sale' },
    { key: 'c-leadTrn', name: 'Trưởng nhóm TRAINER', role: 'Chỉ huy Agent 5·6', platform: 'claude', room: 'manager', fileKey: 'truong-nhom', sub: 'trainer' },
    { key: 'c-ag1soban', name: 'Agent 1 — Số Bán', role: 'Doanh thu 10 hãng & Chưa báo', platform: 'claude', room: 'claude', fileKey: 'so-ban', leader: 'c-leadSale' },
    { key: 'c-ag2tong', name: 'Agent 2 — Báo Cáo Tổng', role: 'Lũy kế tháng & 10-20tr', platform: 'claude', room: 'claude', fileKey: 'bao-cao-tong', leader: 'c-leadSale' },
    { key: 'c-ag3shop', name: 'Agent 3 — Đánh Giá Shop', role: 'Shop PG vs Android & vivo', platform: 'claude', room: 'g1', fileKey: 'danh-gia-shop', leader: 'c-leadSale' },
    { key: 'c-ag4kho', name: 'Agent 4 — Tồn Kho ERP', role: '20 Siêu thị · Model · GB · Màu', platform: 'claude', room: 'claude', fileKey: 'ton-kho', leader: 'c-leadSale' },
    { key: 'x-ag5ttok', name: 'Agent 5 — TikTok', role: 'Quét 12 kênh #OppoĐồngTháp', platform: 'codex', room: 'codex', fileKey: 'tiktok', leader: 'c-leadTrn' },
    { key: 'x-ag6otrn', name: 'Agent 6 — TT & Training', role: 'KQTT & Chiến dịch OTraining', platform: 'codex', room: 'codex', fileKey: 'truyen-thong-training', leader: 'c-leadTrn' },
    { key: 'c-ag7lich', name: 'Agent 7 — Lịch Đội Ngũ', role: 'Đồng bộ ca 9 shop · 11 NV', platform: 'claude', room: 'coord', fileKey: 'lich-doi-ngu', leader: 'ceo' },
  ];

  const RAW = {};
  const EVENTS = [];
  let loadedOnce = false;
  let pulseIdx = 0;

  const clip = (s, n = 180) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  };

  function summarize(def) {
    const j = RAW[def.fileKey];
    if (!j) return 'Đang chờ dữ liệu...';
    if (def.fileKey === 'truong-nhom') {
      const g = j.groups && j.groups[def.sub];
      if (!g) return 'Đang tổng hợp báo cáo nhóm';
      return clip(g.aiComment || g.reportText || 'Đã tổng hợp báo cáo nhóm', 240);
    }
    if (def.fileKey === 'so-ban') {
      const op = ((j.ketQua && j.ketQua.teamTotals) || []).find((x) => /OPPO/i.test(x.brand));
      const unrep = ((j.baoSo && j.baoSo.unreportedPGs) || []).length;
      return `Ngày ${j.targetDateVN || ''}: OPPO ${op ? op.revenueText + ' (' + op.soText + ')' : '-'} · Chưa báo: ${unrep} PG`;
    }
    if (def.fileKey === 'bao-cao-tong') {
      const op = (j.mtd && j.mtd.oppoPhone) || {};
      const r16 = (j.heroModels && j.heroModels.reno16 && j.heroModels.reno16.qty) || 0;
      const a7 = (j.heroModels && j.heroModels.a7Pro && j.heroModels.a7Pro.qty) || 0;
      return `Lũy kế ${j.periodLabel || ''}: OPPO ${op.qty || 0} máy (${op.qtyShare || ''}) · ${op.revText || ''} · Reno16: ${r16}, A7 Pro: ${a7}`;
    }
    if (def.fileKey === 'danh-gia-shop') {
      const shops = j.shops || [];
      const low = shops.filter((s) => /thấp/i.test(String(s.vsVivoStatus || ''))).length;
      return `Đánh giá ${shops.length} shop PG: ${shops.length - low} thắng vivo, ${low} cần đẩy mạnh`;
    }
    if (def.fileKey === 'ton-kho') {
      const t = j.totals || {};
      return `${t.storeCount || 20} shop ERP: Tồn ${t.totalStock || 0} máy · Đang về ${t.totalInTransit || 0} máy`;
    }
    if (def.fileKey === 'tiktok') {
      const t = j.totals || {};
      return `Tháng ${(j.yearMonth || '').slice(5)}: ${t.totalMonthVideos || 0} video #OppoĐồngTháp (${t.totalStaff || 12} NV · Target ${j.monthTarget || 20}/tháng)`;
    }
    if (def.fileKey === 'truyen-thong-training') {
      const m = j.media || {};
      const tr = j.training || {};
      return `TT ${m.campaignName || ''}: ${(m.totals && m.totals.doneCount) || 0}/${(m.totals && m.totals.totalStaff) || 0} NV xong · Training ${tr.campaignName || ''}: ${(tr.totals && tr.totals.allDoneCount) || 0}/${(tr.totals && tr.totals.totalStaff) || 0} NV xong`;
    }
    if (def.fileKey === 'lich-doi-ngu') {
      const td = j.today || {};
      return `Hôm nay ${td.dateVN || ''}: ${td.workingCount || 0} đi làm · ${td.offCount || 0} OFF · ${td.emptyCount || 0} chưa điền ca`;
    }
    return `Cập nhật ${j.updatedAt || ''}`;
  }

  function pushEvt(from, to, kind, body) {
    const t = Date.now();
    EVENTS.push({
      t,
      kind,
      from,
      to,
      title: clip(body, 95),
      body: clip(body, 360),
    });
    if (EVENTS.length > 80) EVENTS.splice(0, EVENTS.length - 80);
  }

  function buildTasks() {
    const tn = RAW['truong-nhom'] && RAW['truong-nhom'].groups;
    const sale = tn && tn.sale;
    const trn = tn && tn.trainer;
    const lich = RAW['lich-doi-ngu'];
    return [
      {
        n: 1,
        name: 'Trưởng nhóm SALE: Số bán, Lũy kế 10-20tr, Shop PG vs vivo & Tồn kho',
        state: sale && sale.okCount === sale.totalMembers ? 'doing' : 'warn',
        holder: 'c-leadSale',
        since: Date.now() - 10 * 60000,
        pkgs: ['sale'],
        stale: false,
        last: sale ? { t: Date.now() - 5 * 60000, live: false, fail: false, pkg: 'SALE', state: `${sale.okCount}/${sale.totalMembers} Agent ổn định`, result: clip(sale.reportText, 120) } : null,
      },
      {
        n: 2,
        name: 'Trưởng nhóm TRAINER: TikTok 20 clip/tháng & Chiến dịch OTraining',
        state: trn && trn.okCount === trn.totalMembers ? 'doing' : 'warn',
        holder: 'c-leadTrn',
        since: Date.now() - 15 * 60000,
        pkgs: ['trainer'],
        stale: false,
        last: trn ? { t: Date.now() - 8 * 60000, live: false, fail: false, pkg: 'TRAINER', state: `${trn.okCount}/${trn.totalMembers} Agent ổn định`, result: clip(trn.reportText, 120) } : null,
      },
      {
        n: 3,
        name: 'Agent 7 — Lịch Đội Ngũ: Đồng bộ ca 9 siêu thị · 11 nhân sự',
        state: 'done',
        holder: 'c-ag7lich',
        since: Date.now() - 20 * 60000,
        pkgs: ['lich'],
        stale: false,
        last: lich && lich.today ? { t: Date.now() - 3 * 60000, live: false, fail: false, pkg: 'LICH', state: `${lich.today.workingCount} đi làm · ${lich.today.offCount} OFF`, result: `${lich.totalEntries || 0} ca đã đồng bộ` } : null,
      },
    ];
  }

  function buildState() {
    const t = Date.now();
    const agents = ROSTER.map((def, idx) => {
      if (def.ceo) {
        return {
          key: 'ceo',
          name: def.name,
          role: def.role,
          platform: 'human',
          room: 'ceo',
          where: 'ceo',
          status: 'active',
          flag: null,
          session: null,
          lastText: 'Theo dõi 2 Trưởng nhóm SALE & TRAINER cùng 7 Agent OPPO Đồng Tháp',
          lastTextAt: t - 60000,
          lastActive: t - 60000,
          hasJournal: true,
          hist: Array.from({ length: 60 }, (_, i) => (i > 40 ? 1 : 0)),
        };
      }
      const isPulsing = idx === (pulseIdx % ROSTER.length) || idx === ((pulseIdx + 4) % ROSTER.length);
      const summary = summarize(def);
      const rawData = RAW[def.fileKey];
      const updatedMs = rawData && rawData.updatedAtIso ? Date.parse(rawData.updatedAtIso) || t - 60000 : t - 120000;
      const isBlocked = def.fileKey === 'ton-kho' && rawData && rawData.sheetSynced === false;
      return {
        key: def.key,
        name: def.name,
        role: def.role,
        platform: def.platform,
        room: def.room,
        where: def.room,
        status: isPulsing ? 'active' : 'idle',
        flag: isBlocked ? 'blocked' : null,
        session: def.key.slice(-6),
        lastText: summary,
        lastTextAt: updatedMs,
        lastActive: isPulsing ? t - 5000 : updatedMs,
        sub: 0,
        hasJournal: true,
        isNew: false,
        hist: Array.from({ length: 60 }, (_, i) => (i % 3 === 0 || isPulsing ? 1 : 0)),
      };
    });

    const team = Array.from({ length: 180 }, (_, i) => ({
      t: t - (179 - i) * 60000,
      n: 3 + (i % 4),
      claude: 2 + (i % 3),
      codex: 1 + (i % 2),
    }));

    const alerts = [];
    const sb = RAW['so-ban'];
    if (sb && sb.baoSo && (sb.baoSo.unreportedPGs || []).length > 0) {
      alerts.push({ level: 'warn', text: `Số bán ${sb.targetDateVN || ''}: còn ${sb.baoSo.unreportedPGs.length} PG chưa báo` });
    }
    const tk = RAW['ton-kho'];
    if (tk && tk.sheetSynced === false) {
      alerts.push({ level: 'bad', text: 'Agent Tồn Kho chưa đổ được Google Sheet (kiểm tra ERP_COOKIE)' });
    }
    const ot = RAW['truyen-thong-training'];
    if (ot && ot.media && ot.media.totals && ot.media.totals.totalMissingAll > 0) {
      alerts.push({ level: 'warn', text: `Truyền thông: còn thiếu ${ot.media.totals.totalMissingAll} bài` });
    }

    const asks = [];
    if (tk && tk.sheetSynced === false) {
      asks.push({ kind: 'stop', who: 'c-ag4kho', since: t - 1800000, text: 'Cập nhật lại ERP_COOKIE để đồng bộ tồn kho' });
    }

    const day0 = new Date(t);
    day0.setHours(0, 0, 0, 0);
    return {
      now: t,
      title: 'Văn Phòng 3D — OPPO Đồng Tháp AI',
      subtitle: '2 Trưởng nhóm · 7 Agent · Dữ liệu Online',
      ownerName: 'Sếp Việt Thái',
      tinKet: { at: t, items: [] },
      agents,
      dev: { holder: null, holderLabel: null, package: null, holderSince: null, idleSince: null, queue: [], lastRows: [], match: { total: 0, ok: 0, pct: 100, bad: [] } },
      turns: [],
      team,
      tasks: buildTasks(),
      sys: { containers: [], cFreeGB: null, diskLabel: '' },
      events: EVENTS.slice(-120),
      alerts,
      asks,
      money: {
        cap: 100,
        days: Array.from({ length: 7 }, (_, i) => ({ t: +day0 - (6 - i) * 86400000, usd: 0, est: 0, turns: 0, unknown: 0, calls: 0 })),
        today: [],
        source: 'github-actions',
        note: 'Chạy tự động trên GitHub Actions miễn phí',
      },
    };
  }

  function buildDocs() {
    const t = Date.now();
    const s = buildState();
    return {
      now: t,
      viec: {
        file: 'OPPO Đồng Tháp',
        at: t,
        title: 'Trọng tâm điều hành hôm nay',
        listAt: t,
        list: [
          { n: '1', viec: 'Trưởng nhóm SALE: Số bán ngày, Lũy kế 10-20tr, Shop PG vs vivo & Tồn kho ERP', chu: 'Trưởng nhóm SALE', datKhi: '1 báo cáo tổng hợp rõ ràng' },
          { n: '2', viec: 'Trưởng nhóm TRAINER: TikTok 20 clip/tháng (#OppoĐồngTháp) & Chiến dịch OTraining', chu: 'Trưởng nhóm TRAINER', datKhi: '100% team đạt KPI' },
          { n: '3', viec: 'Agent 7 — Lịch Đội Ngũ: Theo dõi ca trực 9 siêu thị · 11 nhân sự', chu: 'Agent 7', datKhi: 'Không sót nhân sự chưa điền ca' },
        ],
        history: [],
      },
      goi: [],
      canAnh: s.asks.map((a, i) => ({ ma: `CA-${i + 1}`, luc: 'Hôm nay', ai: a.who, viec: a.text, luaChon: 'Mở Dashboard', trangThai: 'CHỜ', mo: true })),
      noiQuy: {
        file: 'QUY-TAC-DOI.md',
        at: t,
        sections: [
          { title: '1. Cơ cấu 2 Trưởng nhóm', body: '- **Trưởng nhóm SALE**: quản lý Agent 1 (Số Bán), 2 (Báo Cáo Tổng), 3 (Đánh Giá Shop), 4 (Tồn Kho ERP).\n- **Trưởng nhóm TRAINER**: quản lý Agent 5 (TikTok), 6 (Truyền Thông & Training).\n- **Agent 7 (Lịch Đội Ngũ)**: báo cáo trực tiếp Sếp Việt Thái.', changedAt: 0 },
          { title: '2. Quy tắc giờ chốt Agent 1', body: '- Trước **20:00 (GMT+7)**: lấy số ngày hôm trước (`-1`).\n- Từ **20:00 trở đi**: lấy số ngày hôm đó.', changedAt: 0 },
          { title: '3. Bảo toàn dữ liệu', body: '- Báo Cáo Tổng luôn lưu nối tiếp trên `Data tháng 12`, không xóa ngày cũ.\n- TikTok lưu kho theo tháng (`20 video/tháng`).', changedAt: 0 },
        ],
      },
      doiNgu: {
        at: t,
        title: 'Đội Ngũ AI — OPPO Đồng Tháp',
        groups: [
          {
            title: '2 Trưởng nhóm & 7 Agent',
            rows: [
              ['Vai trò', 'Phòng', 'Nhiệm vụ chính'],
              ...ROSTER.map((r) => [r.name, r.room, r.role]),
            ],
          },
        ],
      },
      baiHoc: { at: t, head: ['Chủ đề', 'Lưu ý'], rows: [['Tồn kho ERP', 'Nếu báo lỗi đăng nhập, cập nhật lại Secret ERP_COOKIE.'], ['GitHub Pages', 'Dữ liệu tự đồng bộ mỗi khi bất kỳ Agent nào chạy xong.']] },
      viecLamSau: { at: t, sections: [] },
      tuDien: { at: t, head: ['Thuật ngữ', 'Ý nghĩa'], rows: [['S.O', 'Sell-out (số máy bán ra cho khách)'], ['PG', 'Nhân viên tư vấn OPPO tại siêu thị']] },
      specs: [],
      tasks: s.tasks,
      asks: s.asks,
      dev: s.dev,
      agents: s.agents,
    };
  }

  function buildTongQuan() {
    const s = buildState();
    return {
      now: s.now,
      rows: s.tasks.map((tk) => ({
        n: tk.n,
        viec: tk.name,
        chu: tk.holder === 'c-leadSale' ? 'Trưởng nhóm SALE' : tk.holder === 'c-leadTrn' ? 'Trưởng nhóm TRAINER' : 'Agent 7',
        state: tk.state,
        muc: tk.last ? tk.last.state : '—',
        ket: tk.last ? tk.last.result : '',
      })),
      bots: s.agents.filter((a) => !a.ceo).map((a) => ({
        key: a.key,
        name: a.name,
        status: a.status,
        note: a.lastText,
      })),
    };
  }

  function buildHopThu() {
    return {
      now: Date.now(),
      tong: { cho: 0, qua1h: 0, nhac2: 0 },
      pending: { n: 0, ds: [] },
      roles: ROSTER.filter((r) => !r.ceo).map((r) => ({
        vai: r.name,
        chuaXong: 0,
        qua1h: 0,
        nhac3: 0,
        chuaDoc: 0,
        cuNhat: null,
      })),
    };
  }

  function buildPerf() {
    const s = buildState();
    return {
      now: s.now,
      agents: s.agents.filter((a) => !a.ceo).map((a, i) => ({
        key: a.key,
        name: a.name,
        platform: a.platform,
        grade: a.flag === 'blocked' ? 'C' : i < 3 ? 'A' : 'B',
        score: a.flag === 'blocked' ? 68 : 95 - i * 3,
        done: 12 - i,
        err: a.flag === 'blocked' ? 1 : 0,
        tokens: 0,
        usd: 0,
      })),
      days: [],
      hours: [],
    };
  }

  async function loadAllData() {
    await Promise.all(
      DATA_FILES.map(async (k) => {
        try {
          const r = await nativeFetch(`../data/${k}.json?t=${Date.now()}`, { cache: 'no-store' });
          if (r.ok) RAW[k] = await r.json();
        } catch {}
      })
    );
    if (!loadedOnce) {
      loadedOnce = true;
      ROSTER.filter((r) => !r.ceo).forEach((def) => {
        const to = def.leader || 'ceo';
        pushEvt(def.key, to, 'msg', summarize(def));
      });
    } else {
      pulseIdx++;
      const activeDef = ROSTER[1 + (pulseIdx % (ROSTER.length - 1))];
      if (activeDef) {
        pushEvt(activeDef.key, activeDef.leader || 'ceo', 'msg', summarize(activeDef));
      }
    }
  }

  const nativeFetch = window.fetch.bind(window);
  const readyPromise = loadAllData();
  setInterval(() => {
    loadAllData();
  }, 60000);
  setInterval(() => {
    if (!loadedOnce) return;
    pulseIdx++;
    const activeDef = ROSTER[1 + (pulseIdx % (ROSTER.length - 1))];
    if (activeDef) {
      pushEvt(activeDef.key, activeDef.leader || 'ceo', 'msg', summarize(activeDef));
    }
  }, 4500);

  function jsonResp(obj) {
    return new Response(JSON.stringify(obj), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  window.fetch = async function (input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    const clean = rawUrl.split('?')[0].replace(/^\.\//, '').replace(/^\//, '');
    const map = {
      state: buildState,
      docs: buildDocs,
      tongquan: buildTongQuan,
      hopthu: buildHopThu,
      perf: buildPerf,
    };
    if (map[clean]) {
      await readyPromise;
      return jsonResp(map[clean]());
    }
    if (clean === 'chat/status') {
      return jsonResp({
        authorized: false,
        msg: 'Bản 3D Online đang chạy chế độ xem trực tiếp. Để kích hoạt Agent, quay lại Dashboard chính nhé!',
      });
    }
    if (clean === 'chat/send') {
      return jsonResp({ ok: false, error: 'Bản online chỉ đọc.' });
    }
    return nativeFetch(input, init);
  };

  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.onopen = null;
      this._closed = false;
      const isPerf = String(url).includes('perf');
      const emit = async () => {
        if (this._closed) return;
        await readyPromise;
        if (this.onmessage) {
          this.onmessage({ data: JSON.stringify(isPerf ? buildPerf() : buildState()) });
        }
      };
      setTimeout(() => {
        if (this.onopen) this.onopen({});
        emit();
      }, 150);
      this._timer = setInterval(emit, isPerf ? 3000 : 2000);
    }
    close() {
      this._closed = true;
      clearInterval(this._timer);
    }
  }
  window.EventSource = MockEventSource;
})();

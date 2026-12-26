/* GitHub Pages 静态演示模式：在浏览器内模拟 app.py 的 API（仅在 GitHub Pages / 本地文件 / ?demo=1 时启用）。
   本地 `python app.py` 运行时不会启用，所有改动只保存在当前浏览器的 localStorage。 */
(function () {
  'use strict';
  const DATA = window.OLDER_DEMO_DATA;
  if (!DATA) return;
  const demoFlag = new URLSearchParams(location.search).has('demo');
  const enabled = /(^|\.)github\.io$/i.test(location.hostname) || location.protocol === 'file:' || demoFlag;
  if (!enabled) return;

  const STORAGE_KEY = 'older-v2-pages-demo-v' + DATA.version;
  const TODAY = DATA.demo_date;
  const CATALOG = DATA.catalog;
  const clone = value => JSON.parse(JSON.stringify(value));
  const pad4 = id => 'YL-' + String(id).padStart(4, '0');
  const isoNow = () => new Date().toISOString().slice(0, 19) + 'Z';
  const dateAdd = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

  const ROLE_TAGS = { elder: '老人本人', family: '家属', admin: '社区管理员', worker: '服务人员' };
  const ROLE_LABELS = { elder: '老人端', family: '家属端', admin: '社区工作台', worker: '服务人员端' };
  const CONSENT_LABELS = CATALOG.consent_labels;
  const COMPLAINT_STATUS = CATALOG.complaint_status;
  const ACTION_DEFS = {
    approve: { roles: ['admin'], from: ['pending'], to: 'approved', label: '审核通过' },
    reject: { roles: ['admin'], from: ['pending'], to: 'rejected', label: '审核驳回' },
    cancel: { roles: ['elder', 'family'], from: ['pending', 'approved'], to: 'cancelled', label: '取消申请' },
    assign: { roles: ['admin'], from: ['approved'], to: 'assigned', label: '派单' },
    reassign: { roles: ['admin'], from: ['assigned'], to: 'assigned', label: '改派' },
    accept: { roles: ['worker'], from: ['assigned'], to: 'accepted', label: '接单' },
    decline: { roles: ['worker'], from: ['assigned'], to: 'approved', label: '退单' },
    elder_decline: { roles: ['elder'], from: ['assigned', 'accepted'], to: 'approved', label: '今日不便上门' },
    start: { roles: ['worker'], from: ['accepted'], to: 'submitted', label: '开始服务' },
    visit: { roles: ['worker'], from: ['accepted', 'submitted'], to: 'submitted', label: '提交履约记录' },
    confirm: { roles: ['elder', 'family'], from: ['submitted'], to: 'closed', label: '确认完成' },
  };
  const DELIVERY_STATUSES = ['pending', 'done', 'incomplete'];
  const OUTCOMES = ['completed', 'partial', 'failed'];

  class DemoError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  function fail(status, message) { throw new DemoError(status, message); }

  function freshState() {
    return {
      version: DATA.version,
      session: null,
      accounts: clone(DATA.users),
      profiles: clone(DATA.profiles),
      passwords: Object.fromEntries(Object.keys(DATA.profiles).map(name => [name, DATA.password])),
      recoveryCodes: {},
      orders: clone(DATA.orders).map(order => {
        delete order.review;
        delete order.dispatch_candidates;
        delete order.actions;
        return order;
      }),
      elders: clone(DATA.elders),
      links: clone(DATA.family_links),
      plans: clone(DATA.plans),
      complaints: [],
      reviews: [],
      chats: clone(DATA.chats),
      chatReads: {},
      supportMessages: {},
      supportReads: {},
      nextOrderId: Math.max(...DATA.orders.map(order => order.id), 0) + 1,
      nextDeliverableId: Math.max(...DATA.orders.flatMap(order => (order.deliverables || []).map(item => item.id)), 0) + 1,
      nextMessageId: Math.max(0, ...Object.values(DATA.chats).flat().map(message => message.id), 0) + 1,
      nextComplaintId: 1,
      nextPlanId: Math.max(...DATA.plans.map(plan => plan.id), 0) + 1,
      nextReviewId: 1,
      nextElderId: Math.max(...DATA.elders.map(elder => elder.id), 0) + 1,
      nextUserId: Math.max(...Object.values(DATA.users).map(account => account.id), 0) + 1,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === DATA.version) return parsed;
      }
    } catch (error) { /* ignore corrupt storage */ }
    return freshState();
  }
  const state = loadState();
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (error) { /* storage full or blocked */ }
  }
  function nextCode(prefix) {
    const id = state[prefix + 'Id'] || 1;
    state[prefix + 'Id'] = id + 1;
    return id;
  }

  /* ---------- accounts & sessions ---------- */
  const currentUser = () => (state.session ? state.accounts[state.session] || null : null);
  const accountById = id => Object.values(state.accounts).find(account => account.id === Number(id));
  const elderOfUser = user => state.elders.find(elder => elder.user_id === user.id);
  const elderById = id => state.elders.find(elder => elder.id === Number(id));
  const profileOf = user => state.profiles[user.username];
  const linkOf = (userId, elderId) => state.links.find(link => link.user_id === Number(userId) && link.elder_id === Number(elderId));

  function publicUser(user) {
    const profile = profileOf(user);
    const result = { id: user.id, username: user.username, name: user.name, role: user.role };
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (elder) { result.elder_id = elder.id; result.address = elder.address; result.zone = elder.zone; }
    }
    if (profile && profile.phone) result.phone = profile.phone;
    return result;
  }
  function profileDetails(user) {
    const profile = clone(state.profiles[user.username]);
    const base = publicUser(user);
    const result = { ...base, ...profile };
    if (user.role === 'worker') {
      const worker = DATA.workers.find(item => item.id === user.id);
      result.worker_profile = profile.worker_profile || (worker ? {
        user_id: worker.id, gender: worker.gender, skills: worker.skills.join(','),
        certificate_info: worker.certificate_info, cert_valid_until: worker.cert_valid_until,
        zone: worker.zone, max_daily_orders: worker.max_daily_orders,
      } : null);
    }
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (elder) result.visit_brief = clone(elder.details.visit_brief);
    }
    return result;
  }
  function requireUser() {
    const user = currentUser();
    if (!user) fail(401, '请先登录。');
    return user;
  }
  function requireRole(user, roles, message) {
    if (!roles.includes(user.role)) fail(403, message || '当前角色无权执行该操作。');
  }
  function randomCode(len) {
    let code = '';
    for (let i = 0; i < len; i += 1) code += Math.floor(Math.random() * 10);
    return code;
  }
  function generateVisitCode() {
    const used = new Set(state.orders.filter(order => ['assigned', 'accepted', 'submitted'].includes(order.status)).map(order => order.visit_code));
    let code;
    do { code = String(100000 + Math.floor(Math.random() * 900000)); } while (used.has(code));
    return code;
  }

  /* ---------- order helpers ---------- */
  const ACTIVE_FOR_UNIQUE = order => !['rejected', 'cancelled'].includes(order.status);
  function familyElders(user) {
    return state.links.filter(link => link.user_id === user.id && ['active', 'pending_verify', 'pending_elder'].includes(link.consent_status));
  }
  function canViewOrder(user, order) {
    if (user.role === 'admin') return true;
    if (user.role === 'elder') return order.elder_id === (elderOfUser(user) || {}).id;
    if (user.role === 'family') {
      if (order.requester_id === user.id) return true;
      const link = linkOf(user.id, order.elder_id);
      return Boolean(link && ['active', 'pending_verify'].includes(link.consent_status));
    }
    if (user.role === 'worker') return order.worker_id === user.id;
    return false;
  }
  function visibleOrders(user) {
    return state.orders.filter(order => canViewOrder(user, order));
  }
  function findOrder(oid) {
    const order = state.orders.find(item => item.id === Number(oid));
    if (!order) fail(404, '未找到可查看的服务单。');
    return order;
  }
  function canReschedule(user, order) {
    if (user.role === 'admin') return ['pending', 'approved', 'assigned'].includes(order.status);
    return ['elder', 'family'].includes(user.role) && ['pending', 'approved'].includes(order.status);
  }
  function actionsFor(order, user) {
    const list = [];
    for (const [key, def] of Object.entries(ACTION_DEFS)) {
      if (!def.roles.includes(user.role)) continue;
      if (!def.from.includes(order.status)) continue;
      if (key === 'visit' && !(order.status === 'submitted' && order.outcome == null)) continue;
      let label = def.label;
      if (key === 'confirm' && order.outcome === 'failed') label = '确认结束';
      if (key === 'confirm' && order.outcome === 'partial') label = '确认（留有待办）';
      list.push({ key, label });
    }
    if (['elder', 'family', 'admin'].includes(user.role) && canReschedule(user, order)) list.push({ key: 'reschedule', label: '改约' });
    return list;
  }
  function dispatchCandidates(order) {
    const elder = elderById(order.elder_id);
    const brief = elder ? elder.details.visit_brief || {} : {};
    const pref = brief.preferred_worker_gender || '';
    const requiredSkill = order.required_skill || '';
    const activeOrders = state.orders.filter(item => item.id !== order.id && ACTIVE_FOR_UNIQUE(item));
    return DATA.workers.map(worker => {
      const skillMatch = !requiredSkill || worker.skills.includes(requiredSkill) || worker.skills.includes('通用');
      const genderMatch = !pref ? 'neutral' : (worker.gender === pref ? 'match' : 'mismatch');
      const isPreferred = Number(brief.preferred_worker_id) === worker.id;
      const sameSlotConflict = activeOrders.some(item => item.worker_id === worker.id && item.slot === order.slot);
      const dailyCount = activeOrders.filter(item => item.worker_id === worker.id && item.slot.slice(0, 10) === order.slot.slice(0, 10)).length;
      const warnings = [];
      if (!skillMatch) warnings.push('缺少服务所需技能「' + requiredSkill + '」');
      if (genderMatch === 'mismatch') warnings.push('老人偏好' + pref + '性服务人员');
      if (isPreferred && worker.zone !== order.elder_zone) warnings.push('首选熟人跨片区，相邻时段需预留路程缓冲');
      if (sameSlotConflict) warnings.push('该时段已有其他服务单');
      if (dailyCount >= worker.max_daily_orders) warnings.push('当日接单已达上限');
      let score = 50 + (skillMatch ? 30 : 0) + (isPreferred ? 20 : 0) +
        (genderMatch === 'match' ? 12 : genderMatch === 'mismatch' ? -15 : 0) +
        (worker.zone === order.elder_zone ? 8 : 0) + Math.max(0, 10 - dailyCount * 2) - (sameSlotConflict ? 40 : 0);
      return {
        id: worker.id, name: worker.name, gender: worker.gender, zone: worker.zone, skills: worker.skills,
        certificate_info: worker.certificate_info, cert_valid_until: worker.cert_valid_until,
        required_skill: requiredSkill, skill_match: skillMatch, gender_match: genderMatch,
        is_preferred: isPreferred, same_slot_conflict: sameSlotConflict, daily_count: dailyCount,
        max_daily_orders: worker.max_daily_orders, warnings, score, is_current: order.worker_id === worker.id,
      };
    }).sort((a, b) => b.score - a.score || a.id - b.id);
  }
  function shapeOrder(raw, user) {
    const item = clone(raw);
    const elder = elderById(item.elder_id);
    const brief = elder && elder.details ? elder.details.visit_brief : null;
    item.visit_brief = brief ? clone(brief) : null;
    item.deliverables = clone(raw.deliverables || []);
    item.events = clone(raw.events || []);
    if (user.role === 'worker') {
      const activeStage = ['assigned', 'accepted'].includes(item.status) || (item.status === 'submitted' && item.outcome == null);
      if (!activeStage) { item.address = ''; item.visit_brief = null; }
      else if (item.visit_brief) {
        const safe = item.visit_brief;
        item.visit_brief = {
          access_info: safe.access_info, mobility_level: safe.mobility_level,
          communication_pref: safe.communication_pref, safety_risks: safe.safety_risks,
          handover_note: safe.handover_note, zone: safe.zone,
        };
      }
      item.note = '';
      item.events.forEach(event => { event.note = ''; });
      delete item.review; delete item.can_review; delete item.can_reopen; delete item.can_complain;
    } else {
      const review = state.reviews.find(entry => entry.order_id === item.id) || null;
      item.review = review ? { rating: review.rating, comment: review.comment, created_at: review.created_at, source: review.source, reviewer_role: review.reviewer_role } : null;
      if (['elder', 'family', 'admin'].includes(user.role)) {
        item.can_review = ['elder', 'family'].includes(user.role) && !review && item.status === 'closed' && ['completed', 'partial'].includes(item.outcome);
        item.can_reopen = item.status === 'closed' && (['partial', 'failed'].includes(item.outcome) || ['elder', 'admin'].includes(user.role));
        item.can_complain = ['elder', 'family'].includes(user.role);
      }
    }
    if (user.role === 'admin' && ['approved', 'assigned'].includes(item.status)) item.dispatch_candidates = dispatchCandidates(raw);
    if (!['assigned', 'accepted', 'submitted'].includes(item.status)) item.visit_code = '';
    item.actions = actionsFor(item, user);
    item.source_channel_label = CATALOG.channels[item.source_channel] || item.source_channel;
    item.priority_label = CATALOG.priorities[item.priority] || item.priority;
    return item;
  }
  function orderDetail(oid, user) {
    const raw = findOrder(oid);
    if (!canViewOrder(user, raw)) fail(404, '未找到可查看的服务单。');
    return shapeOrder(raw, user);
  }
  function summaryOf(order) {
    const summary = {};
    for (const field of ['id', 'elder_name', 'elder_zone', 'service_name', 'slot', 'status', 'worker_name', 'worker_id', 'outcome', 'priority', 'source_channel', 'visit_code']) {
      summary[field] = order[field] === undefined ? null : order[field];
    }
    if (!['assigned', 'accepted', 'submitted'].includes(order.status)) summary.visit_code = '';
    return summary;
  }
  const prioRank = order => (order.priority === 'urgent' ? 0 : order.priority === 'high' ? 1 : 2);
  const stageRank = order => (['pending', 'approved', 'assigned'].includes(order.status) ? 0 : order.status === 'submitted' ? 1 : 2);
  function listSort(a, b) {
    return prioRank(a) - prioRank(b) || String(b.updated_at).localeCompare(String(a.updated_at)) || b.id - a.id;
  }

  /* ---------- chat helpers ---------- */
  const orderChatKey = (oid, threadKey) => 'order-' + oid + '-' + threadKey;
  const orderMessages = (oid, threadKey) => (state.chats[orderChatKey(oid, threadKey)] || (state.chats[orderChatKey(oid, threadKey)] = []));
  const supportMessages = accountId => (state.supportMessages[String(accountId)] || (state.supportMessages[String(accountId)] = []));
  const readKey = (oid, threadKey, userId) => oid + ':' + threadKey + ':' + userId;

  function threadLabel(role, kind, workerName, elderName) {
    if (kind === 'community') {
      return ['elder', 'family'].includes(role) ? '社区管理员' : (elderName ? elderName + ' · 老人/家属' : '老人与家属');
    }
    if (role === 'worker') return kind === 'dispatch' ? '社区管理员' : elderName + ' · 老人/家属';
    return '服务人员 ' + (workerName || '');
  }
  function channelsForRole(user, order) {
    const list = [];
    const rules = [
      ['community', ['admin', 'elder', 'family'], false],
      ['dispatch', ['admin', 'worker'], false],
      ['visit', ['elder', 'family', 'worker'], true],
    ];
    for (const [kind, roles, needsAcceptance] of rules) {
      if (!roles.includes(user.role)) continue;
      if (kind !== 'community' && !order.worker_id) continue;
      if (needsAcceptance && !['accepted', 'submitted', 'closed'].includes(order.status)) continue;
      const key = kind === 'community' ? 'community' : kind + '-' + order.worker_id;
      list.push({ key, label: threadLabel(user.role, kind, order.worker_name, order.elder_name) });
    }
    return list;
  }
  function unreadOrder(user, order, threadKey) {
    const list = state.chats[orderChatKey(order.id, threadKey)] || [];
    const last = state.chatReads[readKey(order.id, threadKey, user.id)] || 0;
    return list.filter(message => message.id > last && message.sender_id !== user.id).length;
  }
  function unreadSupport(user, accountId) {
    const list = state.supportMessages[String(accountId)] || [];
    const last = state.supportReads[accountId + ':' + user.id] || 0;
    return list.filter(message => message.id > last && message.sender_id !== user.id).length;
  }
  function messageForClient(message, user) {
    const result = {
      id: message.id, body: message.body || '', created_at: message.created_at,
      sender_name: message.sender_name, sender_role: message.sender_role,
      sender_role_label: ROLE_TAGS[message.sender_role] || '', mine: message.sender_id === user.id,
    };
    if (message.image) {
      result.image = { width: message.image.width, height: message.image.height };
      if (message.body === '[图片]') result.body = '';
    }
    return result;
  }
  function channelPreview(list) {
    if (!list || !list.length) return null;
    const last = list[list.length - 1];
    return { preview: last.body || '[图片]', last_message_at: last.created_at };
  }
  function pushMessage(list, user, payload) {
    const targetList = list;
    if (payload.request_id) {
      const duplicate = targetList.find(message => message.sender_id === user.id && message.request_id === payload.request_id);
      if (duplicate) return duplicate;
    }
    const body = typeof payload.body === 'string' ? payload.body.trim() : '';
    const hasImage = typeof payload.image === 'string' && payload.image.length > 0;
    if (!body && !hasImage) fail(400, '请输入消息内容。');
    if (body.length > 1000) fail(400, '消息内容不能超过 1000 字。');
    const message = {
      id: state.nextMessageId++, body: hasImage && !body ? '[图片]' : body, created_at: isoNow(),
      sender_id: user.id, sender_name: user.name, sender_role: user.role,
      request_id: payload.request_id || '',
    };
    if (hasImage) {
      message.image = { width: 360, height: 240, data: 'data:image/jpeg;base64,' + payload.image };
    }
    targetList.push(message);
    save();
    return message;
  }
  function historyFor(list, query, user) {
    const before = query.get('before');
    const after = query.get('after');
    if (before && after) fail(400, '请选择一个消息翻页方向。');
    let messages = list.slice();
    let more = false;
    if (after != null) {
      const afterId = Number(after);
      messages = messages.filter(message => message.id > afterId).sort((a, b) => a.id - b.id);
      more = messages.length > 40;
      messages = messages.slice(0, 40);
    } else if (before != null) {
      const beforeId = Number(before);
      messages = messages.filter(message => message.id < beforeId).sort((a, b) => a.id - b.id);
      more = messages.length > 40;
      messages = messages.slice(-40);
    } else {
      messages.sort((a, b) => a.id - b.id);
      more = messages.length > 40;
      messages = messages.slice(-40);
    }
    return { messages: messages.map(message => messageForClient(message, user)), more };
  }
  function orderChatRequest(user, order, threadKey, suffix, method, query, payload) {
    const channels = channelsForRole(user, order);
    if (!channels.some(channel => channel.key === threadKey)) fail(404, '未找到可查看的对话。');
    const list = orderMessages(order.id, threadKey);
    if (!suffix) {
      if (method === 'GET') return { messages: historyFor(list, query, user).messages, more: historyFor(list, query, user).more };
      if (method === 'POST') {
        const message = pushMessage(list, user, payload);
        return { status: 201, data: messageForClient(message, user) };
      }
    }
    if (suffix === 'read' && method === 'POST') {
      const lastId = Number(payload.last_id) || 0;
      const key = readKey(order.id, threadKey, user.id);
      state.chatReads[key] = Math.max(state.chatReads[key] || 0, lastId);
      save();
      return {};
    }
    if (/^image\/\d+$/.test(suffix) && method === 'GET') {
      return { image: true };
    }
    fail(404, '消息接口不存在。');
  }
  function supportChatRequest(user, accountId, suffix, method, query, payload) {
    if (user.role !== 'admin' && user.id !== accountId) fail(404, '未找到可查看的客服对话。');
    const account = accountById(accountId);
    if (!account || !['elder', 'family', 'worker'].includes(account.role)) fail(404, '未找到可查看的客服对话。');
    const list = supportMessages(accountId);
    if (!suffix) {
      if (method === 'GET') {
        const label = user.role === 'admin' ? account.name + '（' + (ROLE_TAGS[account.role] || '') + '）' : '社区客服';
        return { channels: [{ key: 'general', label, unread: unreadSupport(user, accountId) }] };
      }
    }
    if (suffix === 'general') {
      if (method === 'GET') return historyFor(list, query, user);
      if (method === 'POST') {
        const message = pushMessage(list, user, payload);
        return { status: 201, data: messageForClient(message, user) };
      }
    }
    if (suffix === 'general/read' && method === 'POST') {
      const lastId = Number(payload.last_id) || 0;
      const key = accountId + ':' + user.id;
      state.supportReads[key] = Math.max(state.supportReads[key] || 0, lastId);
      save();
      return {};
    }
    if (/^general\/image\/\d+$/.test(suffix) && method === 'GET') return { image: true };
    fail(404, '消息接口不存在。');
  }

  /* ---------- inbox / support accounts ---------- */
  function threadLabelAndContact(user, order, kind, threadKey) {
    const label = threadLabel(user.role, kind, order.worker_name, order.elder_name);
    let contactName = '';
    if (kind === 'visit') contactName = ['elder', 'family'].includes(user.role) ? (order.worker_name || '') : order.elder_name + '（老人/家属）';
    else if (user.role === 'admin') contactName = kind === 'dispatch' ? (order.worker_name || '') : order.elder_name + '（' + order.requester_name + '）';
    else contactName = label;
    return { label, contactName };
  }
  function inboxPayload(user, support, query) {
    const threads = [];
    const baseOrders = visibleOrders(user).slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || b.id - a.id);
    for (const order of baseOrders) {
      const channels = channelsForRole(user, order);
      for (const channel of channels) {
        const kind = channel.key.split('-')[0];
        if (support ? kind === 'visit' : kind !== 'visit') continue;
        const list = state.chats[orderChatKey(order.id, channel.key)] || [];
        const last = channelPreview(list);
        const { label, contactName } = threadLabelAndContact(user, order, kind, channel.key);
        threads.push({
          order_id: order.id, thread_key: channel.key, service_name: order.service_name,
          elder_name: order.elder_name, status: order.status, unread: unreadOrder(user, order, channel.key),
          preview: last ? last.preview : null, last_message_at: last ? last.last_message_at : null,
          label, contact_name: contactName, _updated: order.updated_at,
        });
      }
    }
    const keyword = (query.get('keyword') || '').trim().toLowerCase();
    let rows = threads;
    if (keyword) {
      rows = rows.filter(item => [pad4(item.order_id), item.service_name, item.elder_name, item.contact_name, item.label, item.preview || ''].join(' ').toLowerCase().includes(keyword));
    }
    if (query.get('unread') === '1') rows = rows.filter(item => item.unread > 0);
    rows.sort((a, b) => {
      if (support) {
        const unreadDiff = (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0);
        if (unreadDiff) return unreadDiff;
      }
      const at = a.last_message_at ? Date.parse(a.last_message_at) : 0;
      const bt = b.last_message_at ? Date.parse(b.last_message_at) : 0;
      return bt - at || String(b._updated).localeCompare(String(a._updated)) || b.order_id - a.order_id || a.thread_key.localeCompare(b.thread_key);
    });
    const total = rows.length;
    const page = Math.max(1, Number(query.get('page') || 1));
    rows = rows.slice((page - 1) * 20, page * 20).map(item => { const copy = { ...item }; delete copy._updated; return copy; });
    return { threads: rows, total, unread_threads: rows.filter(item => item.unread > 0).length, page };
  }
  function supportAccounts(user) {
    if (user.role === 'admin') {
      const accounts = [];
      for (const [accountId, messages] of Object.entries(state.supportMessages)) {
        if (!messages || !messages.length) continue;
        const account = accountById(Number(accountId));
        if (!account || !['elder', 'family', 'worker'].includes(account.role)) continue;
        const last = messages[messages.length - 1];
        const unread = messages.filter(message => message.sender_id !== user.id &&
          message.id > (state.supportReads[accountId + ':' + user.id] || 0)).length;
        accounts.push({
          id: account.id, unread, name: account.name, role: account.role,
          role_label: ROLE_TAGS[account.role] || '', preview: last.body || '[图片]', created_at: last.created_at,
        });
      }
      accounts.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return accounts;
    }
    const ownMessages = state.supportMessages[String(user.id)] || [];
    const last = ownMessages[ownMessages.length - 1];
    return [{
      id: user.id, unread: unreadSupport(user, user.id), name: '社区客服', role: 'admin',
      role_label: '社区客服', preview: last ? (last.body || '[图片]') : null,
    }];
  }

  /* ---------- catalog / workspace / orders ---------- */
  function catalogForClient() {
    const catalog = clone(CATALOG);
    catalog.elders = state.elders.map(elder => ({
      id: elder.id, name: elder.name, zone: elder.zone, full_name: elder.full_name || '', address: elder.address,
    }));
    catalog.workers = DATA.workers.map(worker => ({
      id: worker.id, name: worker.name, gender: worker.gender, skills: worker.skills.join(','),
      zone: worker.zone, cert_valid_until: worker.cert_valid_until,
    }));
    return catalog;
  }
  function workspaceSummary(user) {
    const orders = visibleOrders(user);
    const counts = {};
    orders.forEach(order => { counts[order.status] = (counts[order.status] || 0) + 1; });
    const activeStatuses = ['pending', 'approved', 'assigned', 'accepted', 'submitted'];
    const todayTotal = orders.filter(order => activeStatuses.includes(order.status) && order.slot >= TODAY + 'T00:00' && order.slot <= TODAY + 'T23:59').length;
    const incomplete = orders.filter(order => order.status === 'closed' && ['failed', 'partial'].includes(order.outcome)).length;
    const queue = orders.filter(order => activeStatuses.includes(order.status)).sort((a, b) =>
      prioRank(a) - prioRank(b) || stageRank(a) - stageRank(b) || String(a.slot).localeCompare(String(b.slot)) || a.id - b.id
    ).slice(0, 8).map(summaryOf);
    const result = { today: TODAY, today_total: todayTotal, counts, incomplete, queue };
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      result.pending_consents = elder ? state.links.filter(link => link.elder_id === elder.id && link.consent_status === 'pending_elder').length : 0;
    } else if (user.role === 'admin') {
      result.open_complaints = state.complaints.filter(item => item.status !== 'resolved').length;
      result.pending_verify = state.links.filter(link => link.consent_status === 'pending_verify').length;
    }
    return result;
  }
  function listOrders(user, query) {
    let rows = visibleOrders(user).slice();
    const start = query.get('start_date') || '';
    const end = query.get('end_date') || '';
    if (start) rows = rows.filter(order => order.slot.slice(0, 10) >= start);
    if (end) rows = rows.filter(order => order.slot.slice(0, 10) <= end);
    const serviceId = Number(query.get('service_id') || 0);
    if (serviceId) rows = rows.filter(order => order.service_id === serviceId);
    const worker = query.get('worker_id') || '';
    if (worker === 'unassigned') rows = rows.filter(order => !order.worker_id);
    else if (worker) rows = rows.filter(order => order.worker_id === Number(worker));
    const bucket = query.get('bucket') || '';
    if (bucket === 'active') rows = rows.filter(order => !['closed', 'rejected', 'cancelled'].includes(order.status));
    if (bucket === 'history') rows = rows.filter(order => ['closed', 'rejected', 'cancelled'].includes(order.status));
    const outcome = query.get('outcome') || '';
    if (outcome) rows = rows.filter(order => order.outcome === outcome);
    const priority = query.get('priority') || '';
    if (priority) rows = rows.filter(order => order.priority === priority);
    const channel = query.get('source_channel') || '';
    if (channel) rows = rows.filter(order => order.source_channel === channel);
    const keyword = (query.get('keyword') || '').trim().toLowerCase();
    if (keyword) {
      rows = rows.filter(order => [pad4(order.id), order.service_name, order.elder_name, order.worker_name || '', order.note || '', order.requester_name || ''].join(' ').toLowerCase().includes(keyword));
    }
    const counts = {};
    rows.forEach(order => { counts[order.status] = (counts[order.status] || 0) + 1; });
    const status = query.get('status') || '';
    const filtered = status ? rows.filter(order => order.status === status) : rows;
    filtered.sort(listSort);
    const resident = ['elder', 'family'].includes(user.role);
    const pageSize = resident && bucket === 'active' ? 15 : 20;
    const page = Math.max(1, Number(query.get('page') || 1));
    const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
    const orders = pageRows.map(order => {
      const summary = summaryOf(order);
      const channels = channelsForRole(user, order).map(channel => channel.key);
      const unreadTotal = channels.reduce((sum, key) => sum + unreadOrder(user, order, key), 0);
      const contactKey = (user.role === 'admin' ? 'dispatch-' : 'visit-') + order.worker_id;
      summary.unread_messages = unreadTotal;
      summary.contact_unread_messages = order.worker_id ? unreadOrder(user, order, contactKey) : 0;
      summary.source_channel_label = CATALOG.channels[order.source_channel] || order.source_channel;
      summary.priority_label = CATALOG.priorities[order.priority] || order.priority;
      if (resident) {
        const elder = elderById(order.elder_id);
        summary.elder_full_name = elder && elder.full_name ? elder.full_name.trim() : null;
      }
      return summary;
    });
    return { orders, counts, total: status ? (counts[status] || 0) : Object.values(counts).reduce((sum, value) => sum + value, 0), page, page_size: pageSize };
  }
  function validateSlot(slot) {
    if (typeof slot !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(slot)) fail(400, '请选择有效服务时间。');
    const hour = Number(slot.slice(11, 13));
    if (hour < 8 || hour > 17) fail(400, '请选择 08:00 至 17:00 的整点。');
    if (Number.isNaN(Date.parse(slot))) fail(400, '请选择有效服务时间。');
  }
  function serviceById(id) {
    return CATALOG.services.find(service => service.id === Number(id));
  }
  function buildOrder(options) {
    const {
      user, elder, service, slot, note, status, sourceChannel, priority,
      customName, customDetail, assessmentBasis, offlineRef, planId, parentOrderId,
    } = options;
    const now = isoNow();
    const id = state.nextOrderId++;
    const deliverables = [];
    const titles = customName && customName !== service.name
      ? []
      : String(service.scope_included || '').split(';').map(text => text.trim()).filter(Boolean);
    if (titles.length) {
      titles.forEach(title => deliverables.push({ id: state.nextDeliverableId++, title, status: 'pending', note: '' }));
    } else {
      deliverables.push({ id: state.nextDeliverableId++, title: customName || service.name, status: 'pending', note: '' });
    }
    const order = {
      id, elder_id: elder.id, requester_id: user.id, requester_role: user.role, service_id: service.id,
      slot, note: note || '', status, worker_id: null, created_at: now, updated_at: now,
      custom_service_name: customName || '', custom_service_detail: customDetail || '',
      source_channel: sourceChannel, priority,
      assessment_basis: assessmentBasis || '', offline_ref: offlineRef || '', visit_code: '',
      reassignment_plan: '', confirmed_by_role: '', reopen_count: 0,
      parent_order_id: parentOrderId || null, plan_id: planId || null,
      elder_name: elder.name, address: elder.address, elder_zone: elder.zone,
      service_name: customName || service.name,
      scope_included: service.scope_included || '', scope_excluded: service.scope_excluded || '',
      coverage_type: service.coverage_type || '', price_hint: service.price_hint || '',
      duration_min: service.duration_min || 60, required_tools: service.required_tools || '',
      required_skill: service.required_skill || '通用',
      worker_name: null, requester_name: user.name, outcome: null, visit_detail: null,
      pending_items: null, visit_recorded_at: null, visit_brief: null,
      deliverables, events: [],
    };
    const channelNote = (CATALOG.channels[sourceChannel] || sourceChannel) + (offlineRef ? '（线下单号 ' + offlineRef + '）' : '');
    order.events.unshift({
      action: 'create', old_status: null, new_status: 'pending',
      note: parentOrderId ? '由 ' + pad4(parentOrderId) + ' 复核重开生成' : (user.role === 'admin' ? channelNote : ''),
      happened_at: now, actor_name: user.name, actor_role: user.role,
    });
    if (status === 'approved') {
      order.events.unshift({
        action: 'approve', old_status: 'pending', new_status: 'approved',
        note: assessmentBasis || '受理窗口直接核验通过', happened_at: now, actor_name: user.name, actor_role: user.role,
      });
    }
    state.orders.push(order);
    return order;
  }
  function createOrder(user, payload) {
    requireRole(user, ['elder', 'family', 'admin'], '当前角色无法提交申请。');
    const service = serviceById(payload.service_id);
    if (!service) fail(400, '服务项目不存在。');
    const slot = String(payload.slot || '');
    validateSlot(slot);
    const note = String(payload.note || '').trim().slice(0, 180);
    if (note.length > 180) fail(400, '必填项为空，或内容超过长度限制。');
    let elderId;
    let sourceChannel;
    let priority = 'normal';
    let assessmentBasis = '';
    let offlineRef = '';
    let status = 'pending';
    if (user.role === 'elder') {
      const own = elderOfUser(user);
      if (!own) fail(404, '未找到您的服务档案。');
      elderId = own.id; sourceChannel = 'elder_web';
      priority = payload.priority === 'high' ? 'high' : 'normal';
    } else if (user.role === 'family') {
      elderId = Number(payload.elder_id);
      const link = linkOf(user.id, elderId);
      if (!link) fail(403, '该服务对象不在账号授权范围。');
      if (link.consent_status === 'pending_elder') fail(403, '该老人尚未确认您的代办授权，请老人本人登录后确认。');
      if (link.consent_status !== 'active' && link.consent_status !== 'pending_verify') fail(403, '老人已撤回或关闭您的代约权限。');
      if (!link.can_book) fail(403, '老人已撤回或关闭您的代约权限。');
      sourceChannel = 'family_web';
      priority = payload.priority === 'high' ? 'high' : 'normal';
    } else {
      elderId = Number(payload.elder_id);
      if (!elderById(elderId)) fail(404, '服务对象不存在。');
      sourceChannel = String(payload.source_channel || 'phone');
      if (!['phone', 'window', 'home_visit'].includes(sourceChannel)) fail(400, '代录渠道无效。');
      priority = String(payload.priority || 'normal');
      if (!CATALOG.priorities[priority]) fail(400, '优先级无效。');
      assessmentBasis = String(payload.assessment_basis || '').trim().slice(0, 200);
      offlineRef = String(payload.offline_ref || '').trim().slice(0, 40);
      status = payload.auto_approve ? 'approved' : 'pending';
    }
    if (state.orders.some(order => order.elder_id === elderId && order.slot === slot && ACTIVE_FOR_UNIQUE(order))) {
      fail(409, '该服务对象在所选时段已有服务单。');
    }
    let customName = '';
    let customDetail = '';
    if (service.name === '其它') {
      customName = String(payload.custom_service_name || '').trim().slice(0, 40);
      if (!customName) fail(400, '请填写自定义服务名称。');
      if (!note) fail(400, '选择“其它”时请填写备注。');
      customDetail = String(payload.custom_service_detail || '').trim().slice(0, 240);
    }
    const elder = elderById(elderId);
    const order = buildOrder({
      user, elder, service, slot, note, status, sourceChannel, priority,
      customName, customDetail, assessmentBasis, offlineRef,
    });
    save();
    return orderDetail(order.id, user);
  }
  function transition(user, oid, action, payload) {
    const command = ACTION_DEFS[action];
    if (!command) fail(400, '未知的处理操作。');
    if (!command.roles.includes(user.role)) fail(403, '当前角色无法执行该操作。');
    const order = findOrder(oid);
    if (!canViewOrder(user, order)) fail(404, '未找到可查看的服务单。');
    const old = order.status;
    if (!command.from.includes(old)) fail(409, '服务单状态已变化，请刷新后处理。');
    const now = isoNow();
    const note = String(payload.note || '').trim().slice(0, 240);
    const reassignmentPlan = String(payload.reassignment_plan || '').trim().slice(0, 200);
    if (['reject', 'reassign', 'decline', 'elder_decline', 'visit'].includes(action) && !note) fail(400, '必填项为空，或内容超过长度限制。');
    let eventNote = note;
    if (['assign', 'reassign'].includes(action)) {
      const workerId = Number(payload.worker_id);
      if (!workerId) fail(400, '请核对所选项目。');
      const workerAccount = accountById(workerId);
      if (!workerAccount || workerAccount.role !== 'worker') fail(400, '请选择有效服务人员。');
      if (workerId === order.worker_id) fail(400, '请选择另一名服务人员。');
      const candidates = dispatchCandidates(order);
      const chosen = candidates.find(item => item.id === workerId);
      if (chosen && !chosen.skill_match && !payload.force_override) {
        fail(409, '「' + chosen.name + '」缺少该服务所需技能「' + chosen.required_skill + '」，请改选匹配人员或勾选特批派单并说明原因。');
      }
      if (state.orders.some(item => item.id !== order.id && item.worker_id === workerId && item.slot === order.slot && ACTIVE_FOR_UNIQUE(item))) {
        fail(409, '该服务人员在所选时段已有服务单。');
      }
      order.worker_id = workerId;
      order.worker_name = workerAccount.name;
      order.visit_code = generateVisitCode();
      if (action === 'reassign' && reassignmentPlan) eventNote = note ? note + '｜替代方案：' + reassignmentPlan : reassignmentPlan;
    }
    if (['decline', 'elder_decline'].includes(action)) { order.worker_id = null; order.worker_name = null; order.visit_code = ''; }
    if (['cancel', 'reject'].includes(action)) order.visit_code = '';
    if (action === 'visit') {
      if (order.outcome != null) fail(409, '该服务单已登记履约结果。');
      const outcome = payload.outcome;
      if (!OUTCOMES.includes(outcome)) fail(400, '请选择履约结果。');
      const pendingItems = String(payload.pending_items || '').trim().slice(0, 240);
      if (outcome === 'partial' && !pendingItems) fail(400, '必填项为空，或内容超过长度限制。');
      if (Array.isArray(payload.deliverables)) {
        for (const entry of payload.deliverables) {
          if (!entry || typeof entry !== 'object') continue;
          const target = order.deliverables.find(item => item.id === Number(entry.id));
          if (target && DELIVERY_STATUSES.includes(entry.status)) {
            target.status = entry.status;
            target.note = String(entry.note || '').trim().slice(0, 120);
          }
        }
      } else if (outcome === 'completed') {
        order.deliverables.forEach(item => { if (item.status === 'pending') item.status = 'done'; });
      }
      order.outcome = outcome;
      order.visit_detail = note;
      order.pending_items = pendingItems;
      order.visit_recorded_at = now;
      const handover = String(payload.handover_note || '').trim().slice(0, 300);
      if (handover) {
        const elder = elderById(order.elder_id);
        if (elder) elder.details.visit_brief.handover_note = handover;
      }
      eventNote = '';
    }
    if (action === 'confirm') {
      order.confirmed_by_role = user.role;
      order.visit_code = '';
      if (order.outcome == null) {
        order.outcome = 'completed';
        order.visit_detail = (ROLE_TAGS[user.role] || '居民') + '确认服务完成。';
        order.visit_recorded_at = now;
      }
    }
    if (reassignmentPlan) order.reassignment_plan = reassignmentPlan;
    order.status = command.to;
    order.updated_at = now;
    order.events.unshift({
      action, old_status: old, new_status: command.to, note: eventNote,
      happened_at: now, actor_name: user.name, actor_role: user.role,
    });
    save();
    return action === 'decline' ? { id: order.id } : orderDetail(order.id, user);
  }
  function rescheduleOrder(user, oid, payload) {
    requireRole(user, ['elder', 'family', 'admin'], '当前角色不能改约。');
    const order = findOrder(oid);
    if (!canViewOrder(user, order)) fail(404, '未找到可查看的服务单。');
    if (!canReschedule(user, order)) fail(409, '当前服务单状态不支持改约，请通过沟通中心联系管理员或使用“今日不便上门”。');
    const slot = String(payload.slot || '');
    validateSlot(slot);
    if (slot === order.slot) fail(400, '请选择与原预约不同的时段。');
    const note = String(payload.note || '').trim().slice(0, 160);
    if (!note) fail(400, '必填项为空，或内容超过长度限制。');
    if (state.orders.some(item => item.id !== order.id && item.elder_id === order.elder_id && item.slot === slot && ACTIVE_FOR_UNIQUE(item))) {
      fail(409, '新时段与服务对象或服务人员的已有预约冲突。');
    }
    if (order.worker_id && state.orders.some(item => item.id !== order.id && item.worker_id === order.worker_id && item.slot === slot && ACTIVE_FOR_UNIQUE(item))) {
      fail(409, '新时段与服务对象或服务人员的已有预约冲突。');
    }
    const oldSlot = order.slot.replace('T', ' ');
    const newSlot = slot.replace('T', ' ');
    order.slot = slot;
    order.updated_at = isoNow();
    order.events.unshift({
      action: 'reschedule', old_status: order.status, new_status: order.status,
      note: oldSlot + ' 改为 ' + newSlot + '。' + note, happened_at: order.updated_at,
      actor_name: user.name, actor_role: user.role,
    });
    save();
    return orderDetail(order.id, user);
  }
  function reopenOrder(user, oid, payload) {
    requireRole(user, ['elder', 'family', 'admin'], '当前角色不能发起复核重开。');
    const original = findOrder(oid);
    if (!canViewOrder(user, original)) fail(404, '未找到可查看的服务单。');
    if (original.status !== 'closed') fail(409, '仅已结束的服务单支持复核重开续办。');
    const slot = String(payload.slot || '');
    validateSlot(slot);
    const reason = String(payload.note || '').trim().slice(0, 180);
    if (!reason) fail(400, '必填项为空，或内容超过长度限制。');
    if (state.orders.some(item => item.elder_id === original.elder_id && item.slot === slot && ACTIVE_FOR_UNIQUE(item))) {
      fail(409, '该服务对象在所选续办时段已有服务单，请换一个时段。');
    }
    const elder = elderById(original.elder_id);
    const service = serviceById(original.service_id);
    const fullNote = ('续办/重开自 ' + pad4(original.id) + '：' + reason + (original.pending_items ? '（原遗留：' + original.pending_items + '）' : '')).slice(0, 180);
    const sourceChannel = user.role === 'elder' ? 'elder_web' : (user.role === 'family' ? 'family_web' : 'phone');
    const next = buildOrder({
      user, elder, service, slot, note: fullNote, status: 'pending', sourceChannel, priority: 'high',
      customName: original.custom_service_name, customDetail: original.custom_service_detail,
      parentOrderId: original.id,
    });
    const originalDeliverables = original.deliverables || [];
    const incomplete = originalDeliverables.filter(item => item.status !== 'done');
    if (incomplete.length) {
      next.deliverables = incomplete.map(item => ({ id: state.nextDeliverableId++, title: item.title, status: 'pending', note: '续办未完成项' }));
    }
    original.reopen_count = (original.reopen_count || 0) + 1;
    original.events.unshift({
      action: 'reopen', old_status: 'closed', new_status: 'closed',
      note: '已发起续办单 ' + pad4(next.id) + '：' + reason, happened_at: isoNow(),
      actor_name: user.name, actor_role: user.role,
    });
    save();
    return orderDetail(next.id, user);
  }
  function submitReview(user, oid, payload) {
    requireRole(user, ['elder', 'family'], '仅老人本人或授权家属可以提交评价。');
    const order = findOrder(oid);
    if (!canViewOrder(user, order)) fail(404, '未找到可查看的服务单。');
    if (!(order.status === 'closed' && ['completed', 'partial'].includes(order.outcome))) fail(409, '服务确认完成后才能评价。');
    if (state.reviews.some(review => review.order_id === order.id)) fail(409, '该服务单已提交评价。');
    const rating = Number(payload.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, '请选择 1 至 5 分。');
    const comment = String(payload.comment || '').trim().slice(0, 500);
    state.reviews.push({
      id: state.nextReviewId++, order_id: order.id, rating, comment, source: 'online',
      reviewer_role: user.role, recorder_id: null, created_at: isoNow(),
      followup_status: 'pending', followup_note: '', followed_at: null,
    });
    save();
    return orderDetail(order.id, user);
  }
  function reviewView(review) {
    const order = findOrder(review.order_id);
    return {
      ...review,
      service_name: order.service_name,
      worker_name: order.worker_name || '未派单',
      slot: order.slot,
    };
  }
  function feedbackList(query) {
    let rows = state.reviews.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.order_id - a.order_id);
    const serviceId = Number(query.get('service_id') || 0);
    const workerId = Number(query.get('worker_id') || 0);
    const rating = query.get('rating') || '';
    const followup = query.get('followup') || '';
    const source = query.get('source') || '';
    rows = rows.filter(review => {
      const order = state.orders.find(item => item.id === review.order_id);
      if (!order) return false;
      if (serviceId && order.service_id !== serviceId) return false;
      if (workerId && order.worker_id !== workerId) return false;
      if (rating === 'low' && review.rating > 3) return false;
      if (rating && rating !== 'low' && review.rating !== Number(rating)) return false;
      if (followup && review.followup_status !== followup) return false;
      if (source && review.source !== source) return false;
      return true;
    });
    const all = rows.map(reviewView);
    const total = all.length;
    const average = total ? Math.round((all.reduce((sum, item) => sum + item.rating, 0) / total) * 10) / 10 : null;
    const lowCount = all.filter(item => item.rating <= 3).length;
    const openCount = all.filter(item => item.followup_status !== 'resolved').length;
    const phoneCount = all.filter(item => item.source === 'phone_followup').length;
    const page = Math.max(1, Number(query.get('page') || 1));
    const pageRows = all.slice((page - 1) * 20, page * 20);
    const unreviewed = state.orders.filter(order => ['closed', 'cancelled', 'rejected'].includes(order.status) &&
      !state.reviews.some(review => review.order_id === order.id)
    ).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 20).map(order => ({
      id: order.id, elder_name: order.elder_name, service_name: order.service_name,
      slot: order.slot, status: order.status, outcome: order.outcome || '',
    }));
    return { reviews: pageRows, unreviewed_orders: unreviewed, total, average, low_count: lowCount, open_count: openCount, phone_count: phoneCount, page };
  }
  function recordPhoneFeedback(user, payload) {
    requireRole(user, ['admin'], '只有社区管理员可代录电话回访评价。');
    const order = state.orders.find(item => item.id === Number(payload.order_id));
    if (!order) fail(404, '未找到对应服务单。');
    if (state.reviews.some(review => review.order_id === order.id)) fail(409, '该服务单已有评价记录。');
    const rating = Number(payload.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, '请选择 1 至 5 分。');
    const comment = String(payload.comment || '').trim().slice(0, 500);
    if (!comment) fail(400, '必填项为空，或内容超过长度限制。');
    const reviewerRole = payload.reviewer_role === 'family' ? 'family' : 'elder';
    state.reviews.push({
      id: state.nextReviewId++, order_id: order.id, rating, comment, source: 'phone_followup',
      reviewer_role: reviewerRole, recorder_id: user.id, created_at: isoNow(),
      followup_status: 'pending', followup_note: '', followed_at: null,
    });
    save();
    return { order_id: order.id };
  }

  /* ---------- consents, visit brief, elders ---------- */
  function elderConsentsPayload(user) {
    const elder = elderOfUser(user);
    if (!elder) fail(404, '未找到对应的老人档案。');
    const orderWeight = status => (status === 'pending_elder' ? 0 : status === 'active' ? 1 : 2);
    const consents = state.links.filter(link => link.elder_id === elder.id).map(link => {
      const account = accountById(link.user_id);
      const profile = account ? state.profiles[account.username] : null;
      return {
        user_id: link.user_id, username: account ? account.username : '', name: account ? account.name : '',
        relationship: link.relationship, consent_status: link.consent_status,
        can_book: link.can_book ? 1 : 0, can_view_health: link.can_view_health ? 1 : 0,
        updated_at: link.updated_at, phone: profile ? profile.phone || '' : '',
        consent_label: CONSENT_LABELS[link.consent_status] || link.consent_status,
      };
    }).sort((a, b) => orderWeight(a.consent_status) - orderWeight(b.consent_status) || a.user_id - b.user_id);
    return {
      elder: { id: elder.id, name: elder.name, address: elder.address, zone: elder.zone },
      visit_brief: clone(elder.details.visit_brief), consents,
    };
  }
  function updateElderConsent(user, familyUserId, payload) {
    requireRole(user, ['elder'], '授权管理仅供老人本人账号使用。');
    const elder = elderOfUser(user);
    if (!elder) fail(404, '未找到老人档案。');
    const link = linkOf(familyUserId, elder.id);
    if (!link) fail(404, '未找到该家属的关联记录。');
    const status = payload.consent_status || link.consent_status;
    if (!['active', 'revoked'].includes(status)) fail(400, '授权状态仅可设为生效或撤回。');
    let canBook = payload.can_book === undefined ? link.can_book : (payload.can_book ? 1 : 0);
    let canView = payload.can_view_health === undefined ? link.can_view_health : (payload.can_view_health ? 1 : 0);
    if (status === 'revoked') { canBook = 0; canView = 0; }
    link.consent_status = status; link.can_book = canBook; link.can_view_health = canView; link.updated_at = isoNow();
    save();
    return elderConsentsPayload(user);
  }
  function saveVisitBrief(user, payload) {
    requireRole(user, ['elder'], '仅老人本人可更新个人入户安全卡。');
    const elder = elderOfUser(user);
    if (!elder) fail(404, '未找到老人档案。');
    const brief = elder.details.visit_brief;
    const limit = (key, max) => { if (payload[key] !== undefined) brief[key] = String(payload[key] || '').slice(0, max); };
    limit('access_info', 240); limit('mobility_level', 160); limit('communication_pref', 160);
    limit('safety_risks', 240); limit('handover_note', 300);
    if (payload.preferred_worker_gender !== undefined) brief.preferred_worker_gender = String(payload.preferred_worker_gender || '');
    if (payload.preferred_worker_id !== undefined) {
      const workerId = payload.preferred_worker_id ? Number(payload.preferred_worker_id) : null;
      const worker = DATA.workers.find(item => item.id === workerId);
      brief.preferred_worker_id = worker ? worker.id : null;
      brief.preferred_worker_name = worker ? worker.name : '';
    }
    brief.zone = elder.zone;
    brief.updated_at = isoNow();
    save();
    return clone(brief);
  }
  function familyEldersPayload(user) {
    requireRole(user, ['family'], '服务对象列表仅供家属账号管理。');
    return state.links.filter(link => link.user_id === user.id).map(link => {
      const elder = elderById(link.elder_id);
      return {
        id: elder.id, name: elder.name, address: elder.address, zone: elder.zone,
        has_account: elder.user_id ? 1 : 0, relationship: link.relationship,
        consent_status: link.consent_status, can_book: link.can_book, can_view_health: link.can_view_health,
        full_name: elder.full_name || '', gender: elder.gender || '', age: elder.age == null ? null : elder.age,
        phone: elder.phone || '', consent_label: CONSENT_LABELS[link.consent_status] || link.consent_status,
      };
    }).sort((a, b) => a.id - b.id);
  }
  function familyElderDetail(user, elderId) {
    requireRole(user, ['family'], '服务对象列表仅供家属账号管理。');
    const link = linkOf(user.id, elderId);
    if (!link) fail(404, '未找到可查看的服务对象。');
    const elder = elderById(elderId);
    const details = elder.details || {};
    const result = {
      consent_status: link.consent_status, can_book: link.can_book, can_view_health: link.can_view_health,
      identity_number: details.identity_number || '', former_employer: details.former_employer || '',
      marital_status: details.marital_status || '', children_location: details.children_location || '',
      health_status: details.health_status || '', notes: details.notes || '',
    };
    if (['pending_elder', 'revoked'].includes(link.consent_status) || !link.can_view_health) {
      result.health_status = '（老人未开放健康详情查看权限）';
      result.identity_number = '（受隐私保护隐藏）';
    }
    result.visit_brief = ['active', 'pending_verify'].includes(link.consent_status) ? clone(elder.details.visit_brief) : null;
    return result;
  }
  function saveElderProfile(user, payload, elderId) {
    requireRole(user, ['family'], '服务对象列表仅供家属账号管理。');
    const fullName = String(payload.full_name || '').trim();
    const name = String(payload.name || '').trim() || fullName;
    const address = String(payload.address || '').trim();
    const zone = String(payload.zone || '').trim() || '长青片区';
    const relationship = String(payload.relationship || '').trim() || '子女';
    if (!fullName || !address) fail(400, '必填项为空，或内容超过长度限制。');
    let elder;
    let link;
    const isNew = !elderId;
    if (isNew) {
      const id = state.nextElderId++;
      elder = {
        id, user_id: null, name, full_name: fullName, address, zone, has_account: 0,
        gender: String(payload.gender || ''), age: payload.age === '' || payload.age == null ? null : Number(payload.age),
        phone: String(payload.phone || ''), details: {},
      };
      elder.details = {
        identity_number: String(payload.identity_number || '').slice(0, 24),
        former_employer: String(payload.former_employer || '').slice(0, 120),
        marital_status: String(payload.marital_status || '').slice(0, 30),
        children_location: String(payload.children_location || '').slice(0, 120),
        health_status: String(payload.health_status || '').slice(0, 500),
        notes: String(payload.notes || '').slice(0, 500),
        visit_brief: {
          elder_id: id, access_info: String(payload.access_info || '').slice(0, 240),
          mobility_level: String(payload.mobility_level || '').slice(0, 160),
          communication_pref: String(payload.communication_pref || '').slice(0, 160),
          preferred_worker_gender: String(payload.preferred_worker_gender || ''),
          safety_risks: String(payload.safety_risks || '').slice(0, 240),
          preferred_worker_id: null, preferred_worker_name: '',
          handover_note: String(payload.handover_note || '').slice(0, 300),
          zone, updated_at: isoNow(),
        },
      };
      state.elders.push(elder);
      link = {
        user_id: user.id, elder_id: id, relationship, consent_status: 'pending_verify',
        can_book: 1, can_view_health: 1, updated_at: isoNow(),
      };
      state.links.push(link);
    } else {
      elder = elderById(elderId);
      link = linkOf(user.id, elderId);
      if (!elder || !link) fail(404, '未找到可编辑的服务对象（或老人尚未同意/已撤回授权）。');
      if (!['active', 'pending_verify'].includes(link.consent_status)) fail(404, '未找到可编辑的服务对象（或老人尚未同意/已撤回授权）。');
      elder.name = name; elder.full_name = fullName; elder.address = address; elder.zone = zone;
      elder.gender = String(payload.gender || ''); elder.phone = String(payload.phone || '');
      elder.age = payload.age === '' || payload.age == null ? null : Number(payload.age);
      const details = elder.details;
      for (const key of ['identity_number', 'former_employer', 'marital_status', 'children_location', 'health_status', 'notes']) {
        if (payload[key] !== undefined) details[key] = String(payload[key] || '').slice(0, 500);
      }
      const brief = details.visit_brief;
      for (const key of ['access_info', 'mobility_level', 'communication_pref', 'preferred_worker_gender', 'safety_risks', 'handover_note']) {
        if (payload[key] !== undefined) brief[key] = String(payload[key] || '').slice(0, 300);
      }
      brief.zone = zone; brief.updated_at = isoNow();
      link.relationship = relationship; link.updated_at = isoNow();
    }
    save();
    return { id: elder.id };
  }
  function linkFamilyElder(user, payload) {
    requireRole(user, ['family'], '仅家属账号可申请关联已有老人账号。');
    const elderUsername = String(payload.elder_username || '').trim();
    const relationship = String(payload.relationship || '').trim();
    if (!elderUsername || !relationship) fail(400, '必填项为空，或内容超过长度限制。');
    const target = state.accounts[elderUsername];
    if (!target || target.role !== 'elder') fail(404, '未找到该老人账号，请核对老人登录账号。');
    const elder = elderOfUser(target);
    if (!elder) fail(404, '未找到该老人账号，请核对老人登录账号。');
    const existing = linkOf(user.id, elder.id);
    if (existing && ['active', 'pending_elder'].includes(existing.consent_status)) fail(409, '您已提交过与该老人的关联申请。');
    if (existing) {
      existing.relationship = relationship; existing.consent_status = 'pending_elder';
      existing.can_book = 1; existing.can_view_health = 1; existing.updated_at = isoNow();
    } else {
      state.links.push({
        user_id: user.id, elder_id: elder.id, relationship, consent_status: 'pending_elder',
        can_book: 1, can_view_health: 1, updated_at: isoNow(),
      });
    }
    save();
    return { id: elder.id, consent_status: 'pending_elder', message: '关联申请已发送，请老人本人登录确认后生效。' };
  }
  function adminEldersPayload() {
    const elders = state.elders.map(elder => ({
      id: elder.id, name: elder.name, address: elder.address, zone: elder.zone,
      has_account: elder.user_id ? 1 : 0, full_name: elder.full_name || '',
      gender: elder.gender || '', age: elder.age == null ? null : elder.age, phone: elder.phone || '',
    }));
    const pending = state.links.filter(link => link.consent_status === 'pending_verify').map(link => {
      const family = accountById(link.user_id);
      const elder = elderById(link.elder_id);
      return {
        family_user_id: link.user_id, family_name: family ? family.name : '', elder_id: link.elder_id,
        elder_name: elder ? elder.name : '', relationship: link.relationship, consent_status: link.consent_status,
      };
    });
    return { elders, pending_verifications: pending };
  }
  function verifyConsent(payload) {
    const link = linkOf(payload.family_user_id, payload.elder_id);
    if (!link || link.consent_status !== 'pending_verify') fail(404, '未找到待社区核验的关联记录。');
    link.consent_status = 'active'; link.updated_at = isoNow();
    save();
    return { family_user_id: link.user_id, elder_id: link.elder_id, consent_status: 'active' };
  }

  /* ---------- complaints & plans ---------- */
  function complaintView(item, user) {
    const order = item.order_id ? state.orders.find(entry => entry.id === item.order_id) : null;
    const reporter = accountById(item.reporter_id);
    return {
      ...item,
      reporter_name: item.anonymous && user.role === 'admin' ? '匿名反映人' : (reporter ? reporter.name : ''),
      service_name: order ? order.service_name : '',
      worker_name: order ? order.worker_name || '' : '',
      elder_name: order ? order.elder_name : '',
      status_label: COMPLAINT_STATUS[item.status] || item.status,
    };
  }
  function listComplaints(user, query) {
    requireRole(user, ['elder', 'family', 'admin'], '为保障投诉保密性，服务人员不可访问投诉记录。');
    const weight = status => (status === 'open' ? 0 : status === 'investigating' ? 1 : 2);
    let rows = state.complaints.slice();
    if (['elder', 'family'].includes(user.role)) rows = rows.filter(item => item.reporter_id === user.id);
    const statusFilter = query.get('status') || '';
    if (statusFilter) rows = rows.filter(item => item.status === statusFilter);
    rows.sort((a, b) => weight(a.status) - weight(b.status) || b.id - a.id);
    return { complaints: rows.map(item => complaintView(item, user)) };
  }
  function createComplaint(user, payload) {
    requireRole(user, ['elder', 'family'], '仅老人本人或家属可提交服务投诉。');
    const category = String(payload.category || '').trim();
    const content = String(payload.content || '').trim();
    if (!CATALOG.complaint_categories.includes(category)) fail(400, '请选择有效的投诉分类。');
    if (!content) fail(400, '必填项为空，或内容超过长度限制。');
    if (content.length > 800) fail(400, '必填项为空，或内容超过长度限制。');
    let orderId = payload.order_id;
    if (orderId === '' || orderId == null) orderId = null;
    else {
      orderId = Number(orderId);
      if (!state.orders.some(order => order.id === orderId)) fail(404, '关联服务单不存在。');
    }
    const deadline = dateAdd(TODAY, 2);
    const id = state.nextComplaintId++;
    const now = isoNow();
    state.complaints.push({
      id, order_id: orderId, reporter_id: user.id, reporter_role: user.role,
      anonymous: payload.anonymous ? 1 : 0, category, content, status: 'open',
      deadline_at: deadline, handler_name: '', resolution_note: '',
      created_at: now, updated_at: now,
    });
    save();
    return { id, status: 'open', deadline_at: deadline };
  }
  function updateComplaint(user, cid, payload) {
    requireRole(user, ['admin'], '只有社区管理员可以处置投诉。');
    const item = state.complaints.find(entry => entry.id === Number(cid));
    if (!item) fail(404, '未找到该投诉记录。');
    const status = String(payload.status || '');
    if (!COMPLAINT_STATUS[status]) fail(400, '无效的处置状态。');
    item.status = status;
    item.handler_name = String(payload.handler_name || '').trim().slice(0, 40);
    item.deadline_at = String(payload.deadline_at || '').trim().slice(0, 20) || item.deadline_at;
    item.resolution_note = String(payload.resolution_note || '').trim().slice(0, 600);
    item.updated_at = isoNow();
    save();
    return { id: item.id, status: item.status };
  }
  function generatedCount(planId) {
    return state.orders.filter(order => order.plan_id === planId && ACTIVE_FOR_UNIQUE(order)).length;
  }
  function listPlans(user) {
    requireRole(user, ['elder', 'family', 'admin'], '周期服务计划由老人、家属或社区管理。');
    let rows = state.plans.slice();
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      rows = rows.filter(plan => elder && plan.elder_id === elder.id);
    } else if (user.role === 'family') {
      rows = rows.filter(plan => plan.creator_id === user.id ||
        state.links.some(link => link.user_id === user.id && link.elder_id === plan.elder_id && ['active', 'pending_verify'].includes(link.consent_status)));
    }
    const weight = status => (status === 'active' ? 0 : status === 'paused' ? 1 : 2);
    rows.sort((a, b) => weight(a.status) - weight(b.status) || b.id - a.id);
    return {
      plans: rows.map(plan => {
        const elder = elderById(plan.elder_id);
        const service = serviceById(plan.service_id);
        const creator = accountById(plan.creator_id);
        return {
          ...plan, elder_name: elder ? elder.name : '', service_name: service ? service.name : '',
          creator_name: creator ? creator.name : '', generated_count: generatedCount(plan.id),
        };
      }),
    };
  }
  function createPlan(user, payload) {
    requireRole(user, ['elder', 'family', 'admin'], '当前角色不能创建周期服务计划。');
    const service = serviceById(payload.service_id);
    if (!service || service.name === '其它') fail(400, '周期计划请选择标准服务项目。');
    let elderId;
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (!elder) fail(404, '未找到老人档案。');
      elderId = elder.id;
    } else {
      elderId = Number(payload.elder_id);
      if (user.role === 'family') {
        const link = linkOf(user.id, elderId);
        if (!link || !['active', 'pending_verify'].includes(link.consent_status) || !link.can_book) fail(403, '该服务对象尚未授权您代约周期服务。');
      } else if (!elderById(elderId)) fail(404, '服务对象不存在。');
    }
    let rawDays = payload.weekdays;
    let days = [];
    if (Array.isArray(rawDays)) days = rawDays.map(Number).filter(day => Number.isInteger(day) && day >= 1 && day <= 7);
    else if (typeof rawDays === 'string') days = rawDays.split(/[,\s]+/).map(Number).filter(day => Number.isInteger(day) && day >= 1 && day <= 7);
    days = [...new Set(days)].sort((a, b) => a - b);
    if (!days.length) fail(400, '请至少选择一个每周服务日（周一至周日）。');
    const hour = String(payload.hour || '');
    if (!/^(0[89]|1[0-7]):00$/.test(hour)) fail(400, '请选择 08:00 至 17:00 的整点。');
    const startDate = String(payload.start_date || '');
    const endDate = String(payload.end_date || '');
    const startMs = Date.parse(startDate + 'T00:00:00Z');
    const endMs = Date.parse(endDate + 'T00:00:00Z');
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) fail(400, '请选择有效的起止日期。');
    if (endMs < startMs || (endMs - startMs) / 86400000 > 180) fail(400, '结束日期须晚于开始日期，且计划周期不超过 180 天。');
    const id = state.nextPlanId++;
    const now = isoNow();
    state.plans.push({
      id, elder_id: elderId, creator_id: user.id, service_id: service.id,
      weekdays: days.join(','), hour, start_date: startDate, end_date: endDate,
      note: String(payload.note || '').trim().slice(0, 180), status: 'active',
      created_at: now, updated_at: now,
    });
    save();
    return { id };
  }
  function updatePlan(user, pid, payload) {
    requireRole(user, ['elder', 'family', 'admin'], '无权修改周期服务计划。');
    const plan = state.plans.find(item => item.id === Number(pid));
    if (!plan) fail(404, '未找到周期计划。');
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (!elder || plan.elder_id !== elder.id) fail(404, '未找到周期计划。');
    } else if (user.role === 'family') {
      const link = linkOf(user.id, plan.elder_id);
      if (!link || !['active', 'pending_verify'].includes(link.consent_status)) fail(404, '未找到周期计划。');
    }
    const status = String(payload.status || '');
    if (!['active', 'paused', 'ended'].includes(status)) fail(400, '无效的计划状态。');
    plan.status = status; plan.updated_at = isoNow();
    save();
    return { id: plan.id, status };
  }
  function generatePlanOrders(user, pid) {
    requireRole(user, ['elder', 'family', 'admin'], '无权生成周期工单。');
    const plan = state.plans.find(item => item.id === Number(pid));
    if (!plan) fail(404, '未找到周期计划。');
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (!elder || plan.elder_id !== elder.id) fail(404, '未找到周期计划。');
    } else if (user.role === 'family') {
      const link = linkOf(user.id, plan.elder_id);
      if (!link || !['active', 'pending_verify'].includes(link.consent_status) || !link.can_book) fail(403, '无权操作该周期计划。');
    }
    if (plan.status !== 'active') fail(409, '仅生效中的周期计划可生成工单，请先恢复计划。');
    const weekdays = new Set(plan.weekdays.split(',').map(Number));
    const startDate = plan.start_date > TODAY ? plan.start_date : TODAY;
    const endDate = plan.end_date < dateAdd(TODAY, 14) ? plan.end_date : dateAdd(TODAY, 14);
    const created = [];
    const skipped = [];
    const conflicts = [];
    for (let day = startDate; day <= endDate; day = dateAdd(day, 1)) {
      const weekday = new Date(day + 'T00:00:00Z').getUTCDay() || 7;
      if (!weekdays.has(weekday)) continue;
      const slot = day + 'T' + plan.hour;
      if (slot <= TODAY + 'T00:00') continue;
      const already = state.orders.find(order => order.plan_id === plan.id && order.slot === slot && ACTIVE_FOR_UNIQUE(order));
      if (already) { skipped.push(slot); continue; }
      const conflict = state.orders.find(order => order.elder_id === plan.elder_id && order.slot === slot && ACTIVE_FOR_UNIQUE(order));
      if (conflict) {
        conflicts.push({ slot, reason: '该时段已有其他服务单 ' + pad4(conflict.id) + '，请人工协调替补时段' });
        continue;
      }
      const elder = elderById(plan.elder_id);
      const service = serviceById(plan.service_id);
      const order = buildOrder({
        user, elder, service, slot, note: plan.note, status: 'pending',
        sourceChannel: 'recurring', priority: 'normal', planId: plan.id,
      });
      order.events[0].note = '由周期计划 #' + plan.id + ' 自动生成';
      created.push({ id: order.id, code: pad4(order.id), slot });
    }
    save();
    return { created, skipped, conflicts };
  }

  /* ---------- profile & account ---------- */
  function updateProfile(user, payload) {
    const existing = state.profiles[user.username];
    const name = String(payload.name || '').trim();
    if (!name) fail(400, '必填项为空，或内容超过长度限制。');
    let username = String(payload.username || existing.username).trim();
    if (!username) fail(400, '必填项为空，或内容超过长度限制。');
    if (username !== user.username && state.accounts[username]) fail(409, '该账号已被使用，请换一个账号。');
    const gender = payload.gender !== undefined ? String(payload.gender || '') : (existing.gender || '');
    if (!['', '男', '女', '其他', '不便透露'].includes(gender)) fail(400, '请选择有效的性别选项。');
    const age = payload.age === '' || payload.age == null ? null : Number(payload.age);
    if (age != null && (!Number.isFinite(age) || age < 0 || age > 150)) fail(400, '年龄须为 0 至 150 的整数。');
    const phone = payload.phone !== undefined ? String(payload.phone || '').trim() : (existing.phone || '');
    const email = payload.email !== undefined ? String(payload.email || '').trim() : (existing.email || '');
    const oldUsername = user.username;
    existing.name = name; existing.username = username; existing.gender = gender; existing.age = age; existing.phone = phone; existing.email = email;
    user.name = name; user.username = username;
    if (username !== oldUsername) {
      state.accounts[username] = user;
      delete state.accounts[oldUsername];
      state.profiles[username] = existing;
      delete state.profiles[oldUsername];
      state.passwords[username] = state.passwords[oldUsername];
      delete state.passwords[oldUsername];
      if (state.session === oldUsername) state.session = username;
    }
    if (user.role === 'elder') {
      const elder = elderOfUser(user);
      if (elder) {
        const address = String(payload.address !== undefined ? payload.address : elder.address).trim() || elder.address;
        const zone = String(payload.zone !== undefined ? payload.zone : elder.zone).trim() || '长青片区';
        elder.name = elder.name === existing.name ? elder.name : elder.name;
        elder.full_name = name; elder.gender = gender; elder.age = age; elder.phone = phone;
        elder.address = address; elder.zone = zone;
        if (elder.details && elder.details.visit_brief) elder.details.visit_brief.zone = zone;
      }
    }
    if (user.role === 'worker') {
      const worker = DATA.workers.find(item => item.id === user.id);
      if (worker) {
        if (gender === '男' || gender === '女') worker.gender = gender;
        if (payload.zone) worker.zone = String(payload.zone).trim() || '长青片区';
      }
    }
    save();
    return profileDetails(user);
  }
  function checkPasswordPayload(payload) {
    const next = String(payload.new_password || payload.password || '');
    const confirm = payload.confirm_password !== undefined ? String(payload.confirm_password) : next;
    if (next.length < 8) fail(400, '密码至少需要 8 个字符。');
    if (next !== confirm) fail(400, '两次输入的新密码不一致。');
    return next;
  }
  function registerAccount(payload) {
    const username = String(payload.username || '').trim();
    const name = String(payload.name || '').trim();
    const role = payload.role === 'family' ? 'family' : 'elder';
    if (!username || !name) fail(400, '必填项为空，或内容超过长度限制。');
    if (state.accounts[username]) fail(409, '该账号已被使用，请换一个账号。');
    const password = checkPasswordPayload(payload);
    const id = state.nextUserId++;
    const profile = {
      id, username, name, role, gender: '', age: null,
      phone: String(payload.phone || '').trim(), email: '',
    };
    state.accounts[username] = { id, username, name, role };
    state.profiles[username] = profile;
    state.passwords[username] = password;
    if (role === 'elder') {
      const address = String(payload.address || '').trim();
      if (!address) fail(400, '必填项为空，或内容超过长度限制。');
      const zone = String(payload.zone || '').trim() || '长青片区';
      const elderId = state.nextElderId++;
      state.elders.push({
        id: elderId, user_id: id, name, full_name: name, address, zone, has_account: 1,
        gender: '', age: null, phone: profile.phone,
        details: {
          identity_number: '', former_employer: '', marital_status: '', children_location: '',
          health_status: '', notes: '',
          visit_brief: {
            elder_id: elderId, access_info: '', mobility_level: '', communication_pref: '',
            preferred_worker_gender: '', safety_risks: '', preferred_worker_id: null,
            preferred_worker_name: '', handover_note: '', zone, updated_at: isoNow(),
          },
        },
      });
      state.accounts[username].elder_id = elderId;
      state.accounts[username].address = address;
      state.accounts[username].zone = zone;
    }
    const code = 'RC-' + randomCode(6);
    state.recoveryCodes[username] = code;
    save();
    return { username, recovery_code: code };
  }
  function resetPassword(payload) {
    const username = String(payload.username || '').trim();
    if (!state.accounts[username]) fail(404, '账号不存在。');
    const code = String(payload.recovery_code || '').trim();
    if (!state.recoveryCodes[username] || state.recoveryCodes[username] !== code) fail(400, '密码恢复码无效或已失效。');
    const password = checkPasswordPayload(payload);
    state.passwords[username] = password;
    const nextCode = 'RC-' + randomCode(6);
    state.recoveryCodes[username] = nextCode;
    save();
    return { username, recovery_code: nextCode };
  }

  /* ---------- public info ---------- */
  function publicVerify(code) {
    const value = String(code || '').trim();
    if (!/^\d{6}$/.test(value)) return { valid: false, message: '请输入 6 位数字来访核验码。' };
    const order = state.orders.find(item => item.visit_code === value && ['assigned', 'accepted', 'submitted'].includes(item.status));
    if (!order) return { valid: false, message: '核验码无效或已作废（可能已退单、改派或结束）。请勿开门，并致电官方热线 0591-8800-9090 核实。' };
    const elder = elderById(order.elder_id);
    const worker = DATA.workers.find(item => item.id === order.worker_id);
    return {
      valid: true, order_code: pad4(order.id), service_name: order.service_name, slot: order.slot,
      status: order.status, status_label: CATALOG.status[order.status] || order.status,
      worker_name: order.worker_name || '', worker_gender: worker ? worker.gender : '',
      zone: elder ? elder.zone : '', notice: '信息已核实（为保护住户隐私，免登录核验不展示门牌号和联系电话）。',
    };
  }
  function publicOverviewPayload() {
    const overview = clone(DATA.public_overview);
    overview.elders = state.elders.map(elder => ({ id: elder.id, name: elder.name, zone: elder.zone, address: elder.address }));
    return overview;
  }

  /* ---------- router ---------- */
  function jsonResponse(status, data) {
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }
  function parseBody(init) {
    if (!init || !init.body) return {};
    try { return JSON.parse(init.body); } catch (error) { return {}; }
  }
  async function handleApi(path, query, method, payload) {
    try {
      let match;
      if (method === 'GET' && path === '/api/public/overview') return jsonResponse(200, publicOverviewPayload());
      if (method === 'GET' && path === '/api/public/verify') return jsonResponse(200, publicVerify(query.get('code')));

      if (method === 'POST' && path === '/api/login') {
        const username = String(payload.username || '').trim();
        const password = String(payload.password || '');
        if (!username || !state.passwords[username] || state.passwords[username] !== password) fail(401, '账号或密码错误。');
        state.session = username;
        save();
        return jsonResponse(200, publicUser(state.accounts[username]));
      }
      if (method === 'POST' && path === '/api/register') return jsonResponse(201, registerAccount(payload));
      if (method === 'POST' && path === '/api/password/reset') return jsonResponse(200, resetPassword(payload));

      if (method === 'POST' && path === '/api/logout') { state.session = null; save(); return jsonResponse(200, {}); }
      if (method === 'GET' && path === '/api/session') {
        const account = currentUser();
        return jsonResponse(200, account ? publicUser(account) : null);
      }

      const user = requireUser();

      if (method === 'POST' && path === '/api/profile') return jsonResponse(200, updateProfile(user, payload));
      if (method === 'GET' && path === '/api/profile') return jsonResponse(200, profileDetails(user));
      if (method === 'POST' && path === '/api/profile/password') {
        if (String(payload.current_password || '') !== state.passwords[user.username]) fail(400, '当前密码不正确。');
        const next = checkPasswordPayload(payload);
        if (next === state.passwords[user.username]) fail(400, '新密码须与当前密码不同。');
        state.passwords[user.username] = next;
        state.session = null;
        save();
        return jsonResponse(200, {});
      }
      if (method === 'POST' && path === '/api/profile/recovery') {
        if (payload.current_password !== undefined && String(payload.current_password) !== state.passwords[user.username]) fail(400, '当前密码不正确。');
        const code = 'RC-' + randomCode(6);
        state.recoveryCodes[user.username] = code;
        save();
        return jsonResponse(200, { username: user.username, recovery_code: code });
      }
      if (method === 'POST' && path === '/api/profile/elders/link') return jsonResponse(201, linkFamilyElder(user, payload));
      if ((match = path.match(/^\/api\/profile\/elders\/(\d+)\/remove$/))) {
        if (method !== 'POST') fail(405, '该操作需要提交确认。');
        requireRole(user, ['family'], '服务对象列表仅供家属账号管理。');
        const index = state.links.findIndex(link => link.user_id === user.id && link.elder_id === Number(match[1]));
        if (index < 0) fail(404, '未找到可删除的服务对象。');
        state.links.splice(index, 1);
        save();
        return jsonResponse(200, {});
      }
      if ((match = path.match(/^\/api\/profile\/elders(?:\/(\d+))?$/))) {
        if (method === 'GET') {
          if (match[1] !== undefined) return jsonResponse(200, familyElderDetail(user, Number(match[1])));
          return jsonResponse(200, familyEldersPayload(user));
        }
        if (method === 'POST') {
          const saved = saveElderProfile(user, payload, match[1] === undefined ? null : Number(match[1]));
          return jsonResponse(match[1] === undefined ? 201 : 200, saved);
        }
      }

      if (method === 'GET' && path === '/api/catalog') return jsonResponse(200, catalogForClient());
      if (method === 'GET' && path === '/api/workspace') return jsonResponse(200, workspaceSummary(user));

      if (path === '/api/orders' && method === 'GET') return jsonResponse(200, listOrders(user, query));
      if (path === '/api/orders' && method === 'POST') return jsonResponse(201, createOrder(user, payload));
      if (method === 'GET' && path === '/api/orders/check-duplicate') {
        const elderId = Number(query.get('elder_id') || 0);
        const slot = query.get('slot') || '';
        const day = slot.slice(0, 10);
        const matches = state.orders.filter(order => order.elder_id === elderId && order.slot.startsWith(day) && ACTIVE_FOR_UNIQUE(order))
          .sort((a, b) => String(a.slot).localeCompare(String(b.slot)))
          .map(order => ({
            id: order.id, code: pad4(order.id), slot: order.slot, status: order.status,
            status_label: CATALOG.status[order.status] || order.status, service_name: order.service_name,
            source_channel: CATALOG.channels[order.source_channel] || order.source_channel,
            exact_conflict: order.slot === slot,
          }));
        return jsonResponse(200, { matches });
      }

      if ((match = path.match(/^\/api\/orders\/(\d+)\/chat(?:\/(.+))?$/))) {
        const order = findOrder(Number(match[1]));
        if (!canViewOrder(user, order)) fail(404, '未找到可查看的服务单。');
        const suffix = match[2] || '';
        if (!suffix && method === 'GET') {
          const channels = channelsForRole(user, order).map(channel => ({ ...channel, unread: unreadOrder(user, order, channel.key) }));
          return jsonResponse(200, { channels, order_state: { status: order.status, worker_id: order.worker_id } });
        }
        let threadKey = suffix;
        let sub = '';
        if (suffix.endsWith('/read')) {
          threadKey = suffix.slice(0, -5);
          sub = 'read';
        } else {
          const imageMatch = suffix.match(/^(.*)\/image\/(\d+)$/);
          if (imageMatch) { threadKey = imageMatch[1]; sub = 'image/' + imageMatch[2]; }
        }
        const result = orderChatRequest(user, order, threadKey, sub, method, query, payload);
        if (result && result.status === 201) return jsonResponse(201, result.data);
        return jsonResponse(200, result);
      }

      if ((match = path.match(/^\/api\/orders\/(\d+)\/review$/)) && method === 'POST') return jsonResponse(201, submitReview(user, Number(match[1]), payload));
      if ((match = path.match(/^\/api\/orders\/(\d+)\/reschedule$/)) && method === 'POST') return jsonResponse(200, rescheduleOrder(user, Number(match[1]), payload));
      if ((match = path.match(/^\/api\/orders\/(\d+)\/reopen$/)) && method === 'POST') return jsonResponse(201, reopenOrder(user, Number(match[1]), payload));
      if ((match = path.match(/^\/api\/orders\/(\d+)\/([a-z_]+)$/)) && method === 'POST') return jsonResponse(200, transition(user, Number(match[1]), match[2], payload));
      if ((match = path.match(/^\/api\/orders\/(\d+)$/)) && method === 'GET') return jsonResponse(200, orderDetail(Number(match[1]), user));

      if (method === 'GET' && path === '/api/schedule') {
        requireRole(user, ['admin', 'worker'], '此页面仅供管理员和服务人员使用。');
        const day = query.get('day') || TODAY;
        const workerId = query.get('worker_id') || '';
        const rows = visibleOrders(user).filter(order => order.slot.startsWith(day) && ACTIVE_FOR_UNIQUE(order) &&
          (user.role !== 'admin' || !workerId || !order.worker_id || order.worker_id === Number(workerId)))
          .sort((a, b) => String(a.slot).localeCompare(String(b.slot)) || a.id - b.id).map(summaryOf);
        return jsonResponse(200, { day, today: TODAY, orders: rows });
      }

      if (method === 'GET' && path === '/api/elder/consents') {
        requireRole(user, ['elder'], '授权管理仅供老人本人账号使用。');
        return jsonResponse(200, elderConsentsPayload(user));
      }
      if ((match = path.match(/^\/api\/elder\/consents\/(\d+)$/)) && method === 'POST') return jsonResponse(200, updateElderConsent(user, Number(match[1]), payload));
      if (method === 'POST' && path === '/api/elder/visit-brief') return jsonResponse(200, saveVisitBrief(user, payload));

      if (method === 'GET' && path === '/api/admin/elders') {
        requireRole(user, ['admin'], '仅社区管理员可查看全部老人档案。');
        return jsonResponse(200, adminEldersPayload());
      }
      if (method === 'POST' && path === '/api/admin/consents/verify') {
        requireRole(user, ['admin'], '仅社区管理员可核验代办关系。');
        return jsonResponse(200, verifyConsent(payload));
      }

      if (method === 'GET' && path === '/api/complaints') return jsonResponse(200, listComplaints(user, query));
      if (method === 'POST' && path === '/api/complaints') return jsonResponse(201, createComplaint(user, payload));
      if ((match = path.match(/^\/api\/complaints\/(\d+)$/)) && method === 'POST') return jsonResponse(200, updateComplaint(user, Number(match[1]), payload));

      if (method === 'GET' && path === '/api/plans') return jsonResponse(200, listPlans(user));
      if (method === 'POST' && path === '/api/plans') return jsonResponse(201, createPlan(user, payload));
      if ((match = path.match(/^\/api\/plans\/(\d+)\/generate$/)) && method === 'POST') return jsonResponse(200, generatePlanOrders(user, Number(match[1])));
      if ((match = path.match(/^\/api\/plans\/(\d+)$/)) && method === 'POST') return jsonResponse(200, updatePlan(user, Number(match[1]), payload));

      if (method === 'GET' && path === '/api/feedback') {
        requireRole(user, ['admin'], '只有社区管理员可以查看和跟进服务反馈。');
        return jsonResponse(200, feedbackList(query));
      }
      if (method === 'POST' && path === '/api/feedback/phone') return jsonResponse(201, recordPhoneFeedback(user, payload));
      if ((match = path.match(/^\/api\/feedback\/(\d+)$/)) && method === 'POST') {
        requireRole(user, ['admin'], '只有社区管理员可以查看和跟进服务反馈。');
        const review = state.reviews.find(item => item.order_id === Number(match[1]));
        if (!review) fail(404, '未找到该服务单的评价。');
        const status = String(payload.status || '');
        if (!CATALOG.followup_status[status]) fail(400, '请选择有效的跟进状态。');
        review.followup_status = status;
        review.followup_note = String(payload.note || '').trim().slice(0, 500);
        review.followed_at = isoNow();
        save();
        return jsonResponse(200, { order_id: review.order_id });
      }

      if (method === 'GET' && path === '/api/inbox') return jsonResponse(200, inboxPayload(user, false, query));
      if (method === 'GET' && path === '/api/support/orders') return jsonResponse(200, inboxPayload(user, true, query));
      if (method === 'GET' && path === '/api/support/accounts') return jsonResponse(200, supportAccounts(user));
      if ((match = path.match(/^\/api\/support\/(\d+)\/chat(?:\/(.+))?$/))) {
        const suffix = match[2] || '';
        const result = supportChatRequest(user, Number(match[1]), suffix, method, query, payload);
        if (result && result.status === 201) return jsonResponse(201, result.data);
        return jsonResponse(200, result);
      }

      fail(404, '接口不存在。');
    } catch (error) {
      if (error instanceof DemoError) return jsonResponse(error.status, { error: error.message });
      console.error('[older-v2 demo]', error);
      return jsonResponse(500, { error: '演示服务暂不可用，请刷新页面重试。' });
    }
  }

  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = async function (input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
    let url;
    try { url = new URL(rawUrl, location.href); } catch (error) { return nativeFetch ? nativeFetch(input, init) : Promise.reject(error); }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      return handleApi(url.pathname, url.searchParams, method, parseBody(init));
    }
    return nativeFetch ? nativeFetch(input, init) : Promise.reject(new Error('fetch unavailable'));
  };

  /* 聊天图片（img.src 不走 fetch，这里直接给出本地 dataURL） */
  window.olderDemoImage = function (base, messageId) {
    try {
      const parts = String(base).split('/');
      let list;
      if (parts[0] === 'orders') list = state.chats[orderChatKey(Number(parts[1]), parts[3])];
      else if (parts[0] === 'support') list = state.supportMessages[String(parts[1])];
      const message = (list || []).find(item => item.id === Number(messageId));
      if (message && message.image && message.image.data) return message.image.data;
    } catch (error) { /* ignore */ }
    return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  };
  window.__olderDemoReset = function () {
    try { localStorage.removeItem(STORAGE_KEY); } catch (error) { /* ignore */ }
    location.reload();
  };
})();

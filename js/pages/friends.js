/**
 * friends.js — 好友模块（对齐 SocialScreens / AddFriendScreen / FriendRequestScreen）
 * 含：好友列表(点击进聊天)、会话列表、添加好友(防抖)、好友申请、黑名单。
 * 历史踩坑防护：申请按钮本地 requesting 防重复；好友列表不展示用户号。
 */
import { h, avatar, clear, toast, header, timePart, confirmBox, promptBox, empty, loading } from '../ui.js';
import { api, unit, silent } from '../api.js';
import { store } from '../store.js';
import { router } from '../router.js';
import { refreshBaseData } from './login.js';

export function renderFriends() {
  const page = h('div', { class: 'page' });
  let tab = 'friends'; // friends | chats | requests | blacklist

  function draw() {
    clear(page);
    const reqCount = store.get('requestCount') || 0;
    const tabs = [
      ['friends', '好友'],
      ['chats', '消息'],
      ['requests', '申请' + (reqCount > 0 ? ' (' + reqCount + ')' : '')],
      ['blacklist', '黑名单']
    ];
    page.appendChild(header('好友', () => router.pop(),
      tab === 'chats'
        ? h('button', { class: 'icon-btn', style: { fontSize: '13px' }, onclick: async () => {
            if (await unit(() => api.markAllRead())) {
              // 全部已读：即时清本地未读并对当前所有 key 立墓碑，防止旧快照复活
              Object.keys(store.get('unread') || {}).forEach(k => store.markUnreadRead(k));
              store.set('unread', {});
              toast('已全部标为已读'); await refreshBaseData(); draw();
            }
            else toast('操作失败');
          } }, '全部已读')
        : h('button', { class: 'icon-btn', onclick: () => router.navigate('addFriend') }, '+')
    ));
    page.appendChild(h('div', { class: 'seg', style: { padding: '8px 12px', margin: 0 } },
      ...tabs.map(([k, label]) => h('button', {
        class: 'btn ' + (tab === k ? 'primary' : 'ghost'),
        onclick: () => { tab = k; draw(); }
      }, label))
    ));

    const body = h('div', { 'data-req-body': tab === 'requests' ? '1' : '', style: { flex: 1, overflowY: 'auto' } });
    page.appendChild(body);
    if (tab === 'friends') drawFriends(body);
    else if (tab === 'chats') drawChats(body);
    else if (tab === 'requests') drawRequests(body);
    else drawBlacklist(body);
  }

  function drawFriends(body) {
    const friends = store.get('friends') || [];
    if (!friends.length) { body.appendChild(empty('还没有好友，点右上角 + 添加')); return; }
    friends.forEach(f => {
      const row = h('div', { class: 'list-row' },
        avatar(f.avatarUrl, f.remark || f.nickname, 44),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, f.remark || f.nickname || '用户'),
          h('div', { class: 'list-sub' }, f.gender ? ('性别：' + (f.gender === 'FEMALE' || f.gender === '女' ? '女' : '男')) : '点击开始聊天')
        ),
        h('button', { class: 'icon-btn', style: { fontSize: '18px' }, onclick: e => { e.stopPropagation(); friendMenu(f); } }, '···')
      );
      // 必须带 id(uid)：聊天页发起语音/视频通话时 call.js 用它作为信令 to，缺 id 会导致 to=0 呼叫被丢弃
      row.addEventListener('click', () => router.navigate('chat', { peer: { id: f.id, userNo: f.userNo, nickname: f.remark || f.nickname, avatarUrl: f.avatarUrl } }));
      body.appendChild(row);
    });
  }

  async function friendMenu(f) {
    const choice = await import('../ui.js').then(m => m.actionSheet((f.remark || f.nickname) + ' — 更多', [
      { label: '修改备注', value: 'remark' },
      { label: '语音通话', value: 'voice' },
      { label: '视频通话', value: 'video' },
      { label: '拉黑好友', value: 'block', danger: true },
      { label: '删除好友', value: 'remove', danger: true }
    ]));
    if (choice === 'remark') {
      const note = await promptBox('修改备注', f.remark || '');
      if (note === null) return;
      const ok = await unit(() => api.setRemark({ userNo: f.userNo, remark: note.trim() }));
      if (ok) { toast('已保存'); await refreshBaseData(); draw(); } else toast('保存失败');
    } else if (choice === 'voice' || choice === 'video') {
      router.navigate('call', { peer: f, video: choice === 'video', outgoing: true });
    } else if (choice === 'block') {
      if (await confirmBox('拉黑好友', '拉黑后将无法互相发送消息与通话，可在黑名单中移出恢复。确定拉黑 ' + (f.remark || f.nickname) + '？')) {
        const ok = await unit(() => api.blockFriend({ userNo: f.userNo }));
        if (ok) { toast('已拉黑'); await refreshBaseData(); draw(); } else toast('拉黑失败');
      }
    } else if (choice === 'remove') {
      if (await confirmBox('删除好友', '确定删除 ' + (f.remark || f.nickname) + '？双方将解除好友关系。')) {
        const ok = await unit(() => api.removeFriend({ userNo: f.userNo }));
        if (ok) { toast('已删除'); await refreshBaseData(); draw(); } else toast('删除失败');
      }
    }
  }

  function drawChats(body) {
    // 群聊入口：安卓端消息页顶部有群聊图标，PWA 补齐，否则群聊页无任何入口
    const groupEntry = h('div', { class: 'list-row' },
      avatar('', '群', 44),
      h('div', { class: 'list-main' },
        h('div', { class: 'list-title' }, '群聊'),
        h('div', { class: 'list-sub' }, '创建或加入群聊')
      ),
      h('span', { style: { color: 'var(--muted, #999)', fontSize: '18px' } }, '›')
    );
    groupEntry.addEventListener('click', () => router.navigate('groupList'));
    body.appendChild(groupEntry);

    const convs = store.get('conversations') || [];
    const unread = store.get('unread') || {};
    if (!convs.length) { body.appendChild(empty('暂无会话，去好友列表发起聊天吧')); return; }
    const sorted = [...convs].sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || String(b.lastTime).localeCompare(String(a.lastTime)));
    sorted.forEach(c => {
      const cnt = Number(unread['p:' + c.peerNo] || 0);
      const row = h('div', { class: 'list-row' },
        avatar(c.peerAvatar, c.peerNickname, 44),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, (c.pinned ? '📌 ' : '') + (c.peerNickname || '用户')),
          h('div', { class: 'list-sub' }, c.lastType === 'TEXT' ? (c.lastContent || '') : '[' + typeLabel(c.lastType) + ']')
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' } },
          h('span', { class: 'list-time' }, timePart(c.lastTime)),
          cnt > 0 ? h('span', { class: 'badge' }, cnt > 99 ? '99+' : String(cnt)) : null
        )
      );
      row.addEventListener('click', async () => {
        store.markUnreadRead('p:' + String(c.peerNo || '').trim().toLowerCase());
        await unit(() => api.markRead({ convKey: 'p:' + String(c.peerNo || '').trim().toLowerCase() }));
        // 服务端会话列表专门返回了 peerId（安卓据此呼叫），PWA 也必须带上，否则通话 to=0
        router.navigate('chat', { peer: { id: c.peerId, userNo: c.peerNo, nickname: c.peerNickname, avatarUrl: c.peerAvatar } });
      });
      body.appendChild(row);
    });
  }

  async function drawRequests(body) {
    body.appendChild(loading());
    let list = [], failed = false;
    try { list = await api.friendRequests(); if (!Array.isArray(list)) list = []; }
    catch (e) { failed = true; list = []; }
    clear(body);
    if (failed) {
      body.appendChild(h('div', { class: 'empty-state' },
        h('div', { class: 'empty-emoji' }, '⚠️'),
        h('p', {}, '好友申请加载失败，请检查网络后重试'),
        h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => drawRequests(body) }, '重新加载')
      ));
      return;
    }
    if (!list.length) { body.appendChild(empty('暂无好友申请')); return; }
    list.forEach(r => {
      body.appendChild(h('div', { class: 'list-row' },
        avatar(r.fromAvatar, r.fromNickname, 44),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, r.fromNickname || '用户'),
          h('div', { class: 'list-sub' }, r.message || '申请添加你为好友'),
          h('div', { class: 'list-time' }, timePart(r.createdAt))
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('button', { class: 'btn primary', style: { padding: '6px 12px', fontSize: '12px' }, onclick: async () => {
            const ok = await unit(() => api.acceptFriend(r.id));
            if (ok) { toast('已添加'); await refreshBaseData(); drawRequests(body); }
          } }, '同意'),
          h('button', { class: 'btn ghost', style: { padding: '6px 12px', fontSize: '12px' }, onclick: async () => {
            const ok = await unit(() => api.rejectFriend(r.id));
            if (ok) { toast('已拒绝'); await refreshBaseData(); drawRequests(body); }
          } }, '拒绝')
        )
      ));
    });
  }

  async function drawBlacklist(body) {
    const list = store.get('blacklist') || [];
    if (!list.length) { body.appendChild(empty('黑名单为空')); return; }
    list.forEach(f => {
      body.appendChild(h('div', { class: 'list-row' },
        avatar(f.avatarUrl, f.nickname, 44),
        h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, f.nickname || '用户')),
        h('button', { class: 'btn ghost', style: { padding: '6px 12px', fontSize: '12px' }, onclick: async () => {
          if (await unit(() => api.unblockFriend({ userNo: f.userNo }))) {
            toast('已移出黑名单'); await refreshBaseData(); draw();
          }
        } }, '解除')
      ));
    });
  }

  draw();
  // 收到好友申请/接受等事件时 badges 会通知：好友/消息 tab 重绘，
  // 申请 tab 直接重新拉一次最新列表，避免停在旧数据上"没反应"。
  const off = store.subscribe('badges', () => {
    if (tab === 'friends' || tab === 'chats' || tab === 'blacklist') draw();
    else if (tab === 'requests') {
      const body = page.querySelector('[data-req-body]');
      if (body) drawRequests(body);
    }
  });
  page._cleanup = () => off && off();
  return page;
}

function typeLabel(t) {
  return ({ IMAGE: '图片', VIDEO: '视频', VOICE: '语音', STICKER: '表情' })[t] || '消息';
}

/** 添加好友页（对齐 AddFriendScreen） */
export function renderAddFriend() {
  const page = h('div', { class: 'page' });
  let found = null, searched = false, searching = false, requesting = false;
  const userInput = h('input', { class: 'input', type: 'text', placeholder: '输入对方用户号（12位）', maxlength: '12' });
  const noteInput = h('input', { class: 'input', type: 'text', placeholder: '验证消息（可选）' });
  const searchBtn = h('button', { class: 'btn primary block' }, '搜索用户');
  const result = h('div', { style: { marginTop: '16px' } });

  searchBtn.addEventListener('click', async () => {
    if (searching) return;
    const no = userInput.value.trim();
    if (no.length !== 12) { toast('用户号为12位'); return; }
    searching = true; searchBtn.disabled = true; searchBtn.textContent = '搜索中…';
    found = await silent(() => api.findByNo(no));
    searched = true; searching = false; searchBtn.disabled = false; searchBtn.textContent = '搜索用户';
    drawResult();
  });

  function drawResult() {
    clear(result);
    if (!searched) return;
    if (!found) { result.appendChild(empty('用户号不存在，请确认后重试')); return; }
    const reqBtn = h('button', { class: 'btn primary block' }, requesting ? '发送中…' : '发送好友申请');
    reqBtn.disabled = requesting;
    reqBtn.addEventListener('click', async () => {
      if (requesting) return;
      requesting = true; reqBtn.disabled = true; reqBtn.textContent = '发送中…';
      const ok = await unit(() => api.addFriend({ userNo: found.userNo, message: noteInput.value.trim() }));
      if (ok) { toast('申请已发送，等待对方同意'); router.pop(); }
      else { requesting = false; reqBtn.disabled = false; reqBtn.textContent = '发送好友申请'; }
    });
    result.appendChild(h('div', { class: 'moment-card' },
      avatar(found.avatarUrl, found.nickname, 48),
      h('div', { style: { marginTop: '8px' } }, h('div', { class: 'list-title' }, found.nickname || '用户')),
      noteInput, reqBtn
    ));
  }

  page.appendChild(header('添加好友', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '16px' } },
    h('label', { class: 'field' }, '对方用户号'),
    userInput,
    h('div', { style: { height: '12px' } }),
    searchBtn,
    result
  ));
  return page;
}

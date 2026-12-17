/**
 * settings.js — 我的 / 服务器设置 / 清除缓存 / 退出登录
 * 对齐 OtherScreens.kt「我的」+ ServerConfig.kt
 */
import { h, avatar, clear, toast, header, promptBox, confirmBox, actionSheet } from '../ui.js';
import { Session, Config } from '../config.js';
import { api, unit } from '../api.js';
import { store } from '../store.js';
import { router } from '../router.js';
import { disconnectAll } from '../ws.js';
import { compressImage, uploadMedia } from '../media.js';

export function renderSettings(params = {}) {
  const page = h('div', { class: 'page' });
  const fromLogin = !!params.fromLogin;

  function draw() {
    clear(page);
    const user = Session.user || {};
    page.appendChild(header(fromLogin ? '服务器设置' : '我的', fromLogin ? () => router.pop() : null));

    if (!fromLogin) {
      // 个人资料卡
      const card = h('div', { class: 'moment-card', style: { display: 'flex', alignItems: 'center', gap: '12px' } },
        avatar(user.avatarUrl, user.nickname || '我', 56),
        h('div', { class: 'list-main' },
          h('div', { style: { fontSize: '18px', fontWeight: '700' } }, user.nickname || '未设置昵称'),
          h('div', { class: 'list-sub' }, '用户号：' + (user.userNo || '')),
          h('div', { class: 'list-sub' }, '积分：' + (store.get('points') || user.points || 10000))
        )
      );
      card.addEventListener('click', () => router.navigate('editProfile'));
      page.appendChild(card);
      page.appendChild(h('div', { class: 'moment-card', style: { padding: 0 } },
        row('👤', '编辑资料', () => router.navigate('editProfile')),
        row('🖼️', '更换头像', () => router.navigate('editProfile')),
        row('📋', '复制用户号', async () => {
          const no = user.userNo || '';
          try { await navigator.clipboard.writeText(no); toast('已复制用户号'); }
          catch (e) { toast('用户号：' + no); }
        })
      ));
    }

    // 通用设置
    page.appendChild(h('div', { style: { height: '14px' } }));
    page.appendChild(h('div', { class: 'moment-card', style: { padding: 0 } },
      row('🌐', '服务器设置', () => router.navigate('settings', { fromLogin: true })),
      row('🧹', '清除媒体缓存', async () => {
        if (await confirmBox('清除媒体缓存', '将清除本机图片/视频/语音缓存，聊天记录不受影响。')) {
          const ts = await unit(() => api.clearMedia()) ? Date.now() : null;
          // 本地媒体均内存态，清缓存主要是清 IndexedDB 临时文件（当前 PWA 不落盘，仅提示）
          toast('已清除媒体缓存');
        }
      }),
      row('ℹ️', '当前服务器', null, Config.display())
    ));

    // 服务器设置页专属：地址编辑
    if (fromLogin) {
      const addrInput = h('input', { class: 'input', value: Config.display(), placeholder: '如 https://chat.example.com 或 192.168.1.5:8080' });
      const box = h('div', { class: 'moment-card' },
        h('label', { class: 'field' }, '后端服务器地址'),
        addrInput,
        h('div', { style: { fontSize: '12px', color: '#9A8A8A', marginTop: '6px' } },
          '支持：IP:端口 / http:// / https://（自动推导 WebSocket）'),
        h('div', { style: { display: 'flex', gap: '10px', marginTop: '12px' } },
          h('button', { class: 'btn primary', style: { flex: 1 }, onclick: () => {
            try { Config.save(addrInput.value); toast('已保存，请重新登录'); addrInput.value = Config.display(); }
            catch (e) { toast(e.message); }
          } }, '保存'),
          h('button', { class: 'btn ghost', style: { flex: 1 }, onclick: () => {
            Config.resetToDefault(); addrInput.value = Config.display(); toast('已恢复默认地址');
          } }, '恢复默认')
        )
      );
      // 插到通用设置之前
      page.insertBefore(box, page.children[1] || null);
      if (Session.isLoggedIn) {
        page.appendChild(h('div', { style: { padding: '20px', textAlign: 'center', fontSize: '12px', color: '#9A8A8A' } },
          '修改地址后需重新登录：退出登录后再进入本页保存。'));
      }
    }

    if (Session.isLoggedIn && !fromLogin) {
      page.appendChild(h('div', { style: { padding: '24px 16px' } },
        h('button', { class: 'btn danger block', onclick: async () => {
          if (await confirmBox('退出登录', '确定退出登录？')) doLogout();
        } }, '退出登录')
      ));
    } else if (!Session.isLoggedIn) {
      page.appendChild(h('div', { style: { padding: '24px 16px' } },
        h('button', { class: 'btn primary block', onclick: () => router.reset('login') }, '返回登录')
      ));
    }
  }

  function row(emoji, label, onClick, rightText) {
    return h('div', { class: 'list-row', onclick: onClick },
      h('span', { style: { fontSize: '20px' } }, emoji),
      h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, label)),
      rightText ? h('span', { class: 'list-sub' }, rightText) : h('span', { style: { color: '#ccc' } }, '›')
    );
  }

  async function doLogout() {
    // 调用登出接口（best-effort）：让服务端 Redis token 失效
    try { await fetch(Config.getBaseUrl() + 'api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + Session.token } }); } catch (e) {}
    disconnectAll();
    Session.clear();
    store.patch({ friends: [], requests: [], conversations: [], unread: {}, blacklist: [] });
    router.reset('login');
  }

  draw();
  return page;
}

/** 编辑资料页（对齐 OtherScreens 资料编辑） */
export function renderEditProfile() {
  const page = h('div', { class: 'page' });
  let user = Session.user || {};
  const nickInput = h('input', { class: 'input', value: user.nickname || '', placeholder: '昵称' });
  let avatarUrl = user.avatarUrl || '';

  // 头像预览：点击即选择图片上传（对齐安卓头像Picker → compressImage → upload → updateProfile）
  const avatarPreview = avatar(avatarUrl, user.nickname || '我', 84);
  avatarPreview.style.cursor = 'pointer';
  const avatarFile = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  avatarFile.addEventListener('change', async () => {
    const f = avatarFile.files && avatarFile.files[0];
    avatarFile.value = '';
    if (!f) return;
    const prevToast = '头像上传中…';
    toast(prevToast);
    try {
      const blob = await compressImage(f, 512, 0.85);
      const info = await uploadMedia(api, blob, f.name || 'avatar.jpg', 'IMAGE');
      const url = info.mediaUrl || info.fileName;
      if (!url) throw new Error('未获取到头像地址');
      // 先立即保存头像（与安卓一致：选中即生效，不必再点保存）
      const updated = await api.updateProfile({ avatarUrl: url });
      avatarUrl = url;
      Session.updateUser(updated); store.set('user', updated); user = updated;
      redrawPreview();
      if (urlInput) urlInput.value = url;
      toast('头像已更新');
    } catch (e) { toast('头像上传失败：' + (e.message || '请重试')); }
  });
  // 头像是 div 容器，重画预览时直接替换其子节点
  function redrawPreview() {
    clear(avatarPreview);
    const inner = avatar(avatarUrl, user.nickname || '我', 84);
    avatarPreview.className = inner.className;
    Object.assign(avatarPreview.style, inner.style);
    while (inner.firstChild) avatarPreview.appendChild(inner.firstChild);
  }
  avatarPreview.addEventListener('click', () => avatarFile.click());

  const urlInput = h('input', { class: 'input', type: 'url', value: avatarUrl, placeholder: '也可直接粘贴头像图片地址（可选）' });
  // 后端返回枚举值 MALE/FEMALE，兼容历史中文值；提交仍用枚举值
  const genderSel = h('select', { class: 'input' },
    h('option', { value: 'FEMALE', selected: user.gender === 'FEMALE' || user.gender === '女' }, '女'),
    h('option', { value: 'MALE', selected: user.gender === 'MALE' || user.gender === '男' }, '男')
  );
  const saveBtn = h('button', { class: 'btn primary block', style: { marginTop: '18px' } }, '保存');
  let busy = false;
  saveBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true; saveBtn.disabled = true;
    try {
      const finalAvatar = urlInput.value.trim() || avatarUrl || null;
      const updated = await api.updateProfile({ nickname: nickInput.value.trim(), gender: genderSel.value, avatarUrl: finalAvatar });
      Session.updateUser(updated); store.set('user', updated);
      toast('已保存'); router.pop();
    } catch (e) { toast(e.message || '保存失败'); busy = false; saveBtn.disabled = false; }
  });
  page.appendChild(header('编辑资料', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center' } },
    avatarPreview,
    h('div', { style: { fontSize: '11px', color: '#9A8A8A', marginTop: '6px' } }, '点击头像可更换'),
    avatarFile
  ));
  page.appendChild(h('div', { style: { padding: '0 16px 16px' } },
    h('label', { class: 'field' }, '昵称'), nickInput,
    h('label', { class: 'field' }, '性别'), genderSel,
    h('label', { class: 'field' }, '头像地址（也可直接粘贴链接）'), urlInput,
    saveBtn
  ));
  return page;
}

(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const t = message => window.NEAI18n?.t(message) || message;
  const translate = () => window.NEAI18n?.refresh();
  const localized = path => `${path}?lang=${document.documentElement.lang === 'en' ? 'en' : 'zh'}`;
  const formValue = (form, name) => form.elements.namedItem(name)?.value ?? '';
  const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const roleLabels = { admin: '管理员', member: '普通会员', visitor: '非协会访问者' };
  let session, profile, people = [], users = [];
  let resetToken = new URLSearchParams(location.hash.slice(1)).get('token');
  if (resetToken) history.replaceState(null, '', location.pathname + location.search);
  function notify(message, error = false) {
    const notice = $('#notice'); if (!notice) return;
    notice.textContent = message; translate(); notice.hidden = false; notice.classList.toggle('error', error);
    notice.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  async function api(path, method = 'GET', body) {
    const response = await fetch(path, { method, credentials: 'same-origin', headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(session?.csrf ? { 'X-CSRF-Token': session.csrf } : {})
    }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401 && !$('#login-form')) notify('登录已失效，请重新登录。', true);
      throw new Error(data.error || '操作失败，请稍后重试。');
    }
    return data;
  }
  function submit(selector, action) {
    $(selector)?.addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget, button = form.querySelector('button[type="submit"],button:not([type])');
      if (button) button.disabled = true;
      try { await action(form); } catch (error) { notify(error.message, true); }
      finally { if (button) button.disabled = false; }
    });
  }
  function run(button, action) {
    button?.addEventListener('click', async () => {
      button.disabled = true;
      try { await action(); } catch (error) { notify(error.message, true); }
      finally { button.disabled = false; }
    });
  }
  function updateFiles(p) {
    profile = p;
    people = people.map(existing => existing.id === p.id ? p : existing);
    const form = $('#profile-form');
    form.elements.namedItem('version').value = p.version;
    $('#view-profile').href = `/profile.html?id=${p.id}`;
    const preview = $('#photo-preview'); preview.hidden = !p.photo;
    if (p.photo) preview.src = p.photo;
    $('#resume-current').textContent = p.resume ? '已上传 PDF 简历。' : '尚未上传附件';
    translate();
  }
  function updateCounts() {
    for (const input of document.querySelectorAll('[data-limit]')) {
      const length = Array.from(input.value.trim()).length, limit = Number(input.dataset.limit);
      const count = document.querySelector(`[data-count="${input.name}"]`);
      count.textContent = `${length} / ${limit}`; count.classList.toggle('over-limit', length > limit);
      input.setCustomValidity(length > limit ? t('最多填写 50 字。') : '');
    }
  }
  function fillProfile(p) {
    profile = p;
    const form = $('#profile-form');
    form.hidden = !p; $('#upload-section').hidden = !p;
    if (!p) return;
    for (const field of form.elements) {
      if (field.name?.startsWith('show_')) { field.checked = p.visibility?.[field.name.slice(5)] !== false; continue; }
      if (!field.name || !(field.name in p)) continue;
      if (field.type === 'checkbox') field.checked = !!p[field.name];
      else field.value = p[field.name];
    }
    updateFiles(p);
    updateCounts();
  }
  function profileOptions(selected = '', userId = null) {
    return `<option value="">${t('暂不绑定')}</option>` + people.map(p => {
      const owner = users.find(u => u.profileId === p.id && u.id !== userId);
      return `<option value="${p.id}" ${Number(selected) === p.id ? 'selected' : ''} ${owner ? 'disabled' : ''}>${e(p.name)} · #${p.id}${owner ? t('（已绑定）') : ''}</option>`;
    }).join('');
  }
  function renderUsers() {
    const query = ($('#user-search')?.value || '').toLowerCase();
    const filtered = users.filter(u => `${u.username} ${u.displayName}`.toLowerCase().includes(query));
    $('#users-body').innerHTML = filtered.map(u => `<tr><td><strong>${e(u.displayName)}</strong><small>${e(u.username)}</small></td><td>${roleLabels[u.role]}</td><td>${e(people.find(p => p.id === u.profileId)?.name || '未绑定')}</td><td><span class="status-badge ${u.active ? '' : 'inactive'}">${u.active ? '已启用' : '已停用'}</span></td><td><div class="table-actions"><button class="text-button" data-edit-user="${u.id}">编辑</button>${u.id !== session.user.id ? `<button class="text-button" data-reset-user="${u.id}" ${u.active ? '' : 'disabled'}>重置密码</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="5">没有找到匹配的账号。</td></tr>';
    $('#create-profile-select').innerHTML = profileOptions();
    translate();
  }
  async function refreshAdmin(selected) {
    const [a,b] = await Promise.all([api('/api/admin/users'), api('/api/admin/profiles')]);
    users = a.users; people = b.profiles;
    renderUsers();
    $('#profile-picker').innerHTML = '<option value="">请选择一位成员</option>' + people.map(p => `<option value="${p.id}" ${Number(selected) === p.id ? 'selected' : ''}>${e(p.name)} · ${p.published ? '公开' : '未公开'}</option>`).join('');
    if (selected) fillProfile(people.find(p => p.id === Number(selected)));
    translate();
  }
  function showToken(url) {
    $('#token-result').hidden = false; $('#token-url').value = url;
    $('#token-result').scrollIntoView({block:'center', behavior:'smooth'});
  }
  async function auditLog() {
    const { entries } = await api('/api/admin/audit');
    const labels = { 'profile.update':'修改资料', 'profile.create':'新增资料', 'account.create':'创建账号', 'account.update':'调整账号与权限', 'account.register':'注册访问者账号', 'account.login':'登录', 'account.reset-link':'生成重置链接', 'password.change':'修改密码', 'password.reset':'完成密码重置', 'file.upload':'上传文件', 'file.remove':'移除文件', 'admin.bootstrap':'初始化管理员' };
    $('#audit-body').innerHTML = entries.map(a => `<tr><td>${new Date(a.created_at).toLocaleString('zh-CN')}</td><td>${e(a.username || '系统')}</td><td>${e(labels[a.action] || a.action)}</td><td>${e(a.target)}</td></tr>`).join('') || '<tr><td colspan="4">暂无操作记录。</td></tr>';
    translate();
  }
  async function init() {
    session = await api('/api/me');
    if ($('#user-summary')) {
      if (!session.user) { location.replace(localized('/login.html')); return; }
      $('#user-summary').textContent = `${session.user.displayName} · ${t(roleLabels[session.user.role])}`;
    }
    submit('#login-form', async form => {
      session = await api('/api/login', 'POST', {username:formValue(form,'username'), password:formValue(form,'password')});
      location.assign(localized('/account.html'));
    });
    submit('#register-form', async form => {
      session = await api('/api/register','POST',{username:formValue(form,'username'),displayName:formValue(form,'displayName'),password:formValue(form,'password')});
      location.assign(localized('/account.html'));
    });
    submit('#reset-form', async form => {
      if (!resetToken) throw new Error('缺少有效链接，请向管理员重新获取。');
      if (formValue(form,'password') !== formValue(form,'confirm')) throw new Error('两次输入的密码不一致。');
      await api('/api/reset','POST',{token:resetToken,password:formValue(form,'password')});
      resetToken = null; session = null; form.reset(); form.hidden = true;
      notify('密码已设置成功，请返回登录页面登录。');
    });
    run($('#logout'), async () => { await api('/api/logout','POST',{}); location.assign(localized('/login.html')); });
    submit('#password-form', async form => {
      await api('/api/password','POST',{currentPassword:formValue(form,'currentPassword'),password:formValue(form,'password')});
      session = null; form.reset(); notify('密码已修改，正在返回登录页面。'); location.assign(localized('/login.html'));
    });
    submit('#profile-form', async form => {
      if (!profile.photo) throw new Error('请先上传个人照片，再保存资料。');
      const body = { visibility: {} };
      for (const field of form.elements) {
        if (!field.name || field.name === 'id') continue;
        if (field.name.startsWith('show_')) { body.visibility[field.name.slice(5)] = field.checked; continue; }
        body[field.name] = field.type === 'checkbox' ? field.checked : ['version','sortOrder'].includes(field.name) ? Number(field.value) : field.value;
      }
      const { profile: saved } = await api(`/api/profiles/${profile.id}`,'PATCH',body);
      fillProfile(saved); notify('资料已保存，公开页面已同步更新。');
      if ($('#users-body')) await refreshAdmin(saved.id);
    });
    for (const kind of ['photo','resume']) {
      submit(`#${kind}-form`, async form => {
        const file = form.elements.file.files[0];
        if (!file) throw new Error('请先选择文件。');
        if (file.size > (kind === 'photo' ? 2 : 5) * 1024 * 1024) throw new Error('文件超过大小限制。');
        if (profile[kind] && !confirm(t(kind === 'photo' ? '是否用新照片替换当前照片？上传成功后，旧照片将不再展示。' : '是否用新简历替换当前简历？上传成功后，旧简历将不再展示。'))) return;
        const data = await new Promise((resolve,reject) => {
          const reader = new FileReader(); reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(new Error('读取文件失败。')); reader.readAsDataURL(file);
        });
        const result = await api(`/api/profiles/${profile.id}/upload`,'POST',{kind,data,version:profile.version});
        updateFiles(result.profile); form.elements.file.value = ''; notify('文件已上传。其他尚未保存的文字，请点击“保存资料”。');
      });
    }
    if ($('#users-body')) {
      await refreshAdmin();
      $('#user-search').addEventListener('input', renderUsers);
      $('#profile-picker').addEventListener('change', event => fillProfile(people.find(p => p.id === Number(event.target.value))));
      for (const button of document.querySelectorAll('[data-tab]')) run(button, async () => {
        for (const tab of document.querySelectorAll('[data-tab]')) {
          const selected = tab === button; tab.setAttribute('aria-selected', String(selected));
          document.getElementById(tab.dataset.tab).hidden = !selected;
        }
        if (button.dataset.tab === 'audit-panel') await auditLog();
      });
      $('#users-body').addEventListener('click', async event => {
        const edit = event.target.closest('[data-edit-user]'), reset = event.target.closest('[data-reset-user]');
        try {
          if (edit) {
            const u = users.find(x => x.id === Number(edit.dataset.editUser)), form = $('#user-form');
            $('#user-editor').hidden = false;
            form.elements.id.value = u.id; form.elements.displayName.value = u.displayName; form.elements.role.value = u.role;
            form.elements.active.checked = u.active;
            $('#edit-profile-select').innerHTML = profileOptions(u.profileId, u.id);
            $('#user-editor').scrollIntoView({block:'center',behavior:'smooth'});
          }
          if (reset) {
            const u = users.find(x => x.id === Number(reset.dataset.resetUser));
            if (!confirm(document.documentElement.lang === 'en' ? `Create a reset link for ${u.displayName}? All their current sessions will end.` : `为 ${u.displayName} 生成重置链接？该账号现有登录会立即失效。`)) return;
            reset.disabled = true;
            showToken((await api(`/api/admin/users/${u.id}/reset`,'POST',{})).url);
            reset.disabled = false;
          }
        } catch (error) { if (reset) reset.disabled = false; notify(error.message,true); }
      });
      submit('#user-form', async form => {
        const userId = Number(formValue(form,'id'));
        await api(`/api/admin/users/${userId}`,'PATCH',{displayName:formValue(form,'displayName'),role:formValue(form,'role'),active:form.elements.active.checked,profileId:formValue(form,'profileId') ? Number(formValue(form,'profileId')) : null});
        if (userId === session.user.id) { location.assign(localized('/login.html')); return; }
        $('#user-editor').hidden = true; await refreshAdmin(profile?.id); notify('账号设置已更新。');
      });
      submit('#create-user-form', async form => {
        const result = await api('/api/admin/users','POST',{username:formValue(form,'username'),displayName:formValue(form,'displayName'),role:formValue(form,'role'),profileId:formValue(form,'profileId') ? Number(formValue(form,'profileId')) : null});
        form.reset(); await refreshAdmin(profile?.id);
        $('#token-result').hidden = true;
        notify('账号已创建，初始密码为 123456。登录后可在个人中心修改密码。');
      });
      run($('#new-profile'), async () => {
        const name = prompt(t('请输入新成员的姓名')); if (!name?.trim()) return;
        const result = await api('/api/admin/profiles','POST',{name:name.trim()});
        await refreshAdmin(result.profile.id); notify('资料已创建，默认未公开。填写并保存后可绑定账号。');
      });
      run($('#copy-token'), async () => {
        try { await navigator.clipboard.writeText($('#token-url').value); notify('链接已复制。'); }
        catch { $('#token-url').select(); notify('请复制已选中的链接。'); }
      });
    } else if ($('#profile-form')) {
      const result = await api('/api/my-profile'); fillProfile(result.profile);
      $('#visitor-note').hidden = !!result.profile;
      if (!result.profile) $('#profile-form').closest('.panel').hidden = true;
    }
    for (const input of document.querySelectorAll('[data-limit]')) input.addEventListener('input', updateCounts);
    document.addEventListener('site-language', () => {
      if (session?.user && $('#user-summary')) $('#user-summary').textContent = `${session.user.displayName} · ${t(roleLabels[session.user.role])}`;
      updateCounts();
    });
    translate();
  }
  init().catch(error => notify(error.message || '页面加载失败，请刷新重试。',true));
})();

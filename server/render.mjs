import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml as e } from './security.mjs';

export function renderer(root) {
  const originals = new Map(['index','people','contact','research','seminars'].map(name =>
    [name, readFileSync(join(root, `${name}.html`), 'utf8')]));
  const source = originals.get('contact');
  function decorate(html, user, current = '') {
    const link = user ? `<a href="account.html" data-dest="account"${current === 'account' ? ' aria-current="page"' : ''}>个人中心</a>${user.role === 'admin' ? `<a href="admin.html" data-dest="admin"${current === 'admin' ? ' aria-current="page"' : ''}>管理后台</a>` : ''}` : '<a href="login.html" data-dest="login">登录</a>';
    return html.replace('</head>', '<link rel="stylesheet" href="assets/account.css?v=20261126b"></head>')
      .replace('</footer>', '<p class="filing" translate="no"><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">苏ICP备2026074433号-2</a></p></footer>')
      .replace(/(<nav class="main-nav"[^>]*>)([\s\S]*?)(<\/nav>)/, `$1$2${link}$3`)
      .replace(/(<nav aria-label="手机导航">)([\s\S]*?)(<\/nav>)/, `$1$2${link}$3`)
      .replace('<script src="assets/site.js"></script>', '<script src="assets/portal-i18n.js?v=20261126b"></script><script src="assets/site.js?v=20261126b"></script>');
  }
  function shell(title, content, user, script = true) {
    return decorate(source.replace(/<title>.*?<\/title>/, `<title>${e(title)} · 南京大学经济学协会</title>`)
      .replace('data-initial="contact"', 'data-initial="portal"')
      .replace(/ aria-current="page"/g, '')
      .replace(/<main[\s\S]*?<\/main>/, `<main id="main" class="portal" tabindex="-1"><noscript><p class="notice error">账号功能需要启用 JavaScript。</p></noscript>${content.replace(/<form /g, '<form method="post" action="/api/form-unavailable" ')}</main>`)
      .replace('<script src="assets/site.js"></script>', '<script src="assets/site.js"></script>' + (script ? '<script src="assets/account.js?v=20261126b" defer></script>' : '')), user, title === '个人中心' ? 'account' : title === '管理员后台' ? 'admin' : '');
  }
  function portrait(p, home = false) {
    let photo = p.photo;
    if (home && photo.startsWith('assets/')) photo = photo.replace('-profile.', '-home.');
    return `<figure class="portrait-frame ${home ? 'card-portrait' : 'profile-portrait'}${photo ? '' : ' initials tone-2'}">${photo
      ? `<img src="${e(photo)}" alt="${e(p.name)}" loading="lazy" decoding="async" draggable="false">`
      : `<span class="monogram" aria-hidden="true">${e(p.name.slice(0, 1))}</span>`}</figure>`;
  }
  function row(p) {
    return `<article class="profile-row" data-profile="${e(p.name)}">${portrait(p)}<div class="profile-info"><div class="profile-name"><h2><a href="profile.html?id=${p.id}">${e(p.name)}</a></h2><span class="profile-role">${e(p.title)}</span></div><dl class="profile-fields"><div><dt>${p.kind === 'faculty' ? '单位与职务' : '年级与专业'}</dt><dd>${e(p.course || '未提供')}</dd></div><div><dt>研究兴趣</dt><dd>${e(p.interests || '未提供')}</dd></div></dl><a class="profile-more" href="profile.html?id=${p.id}">查看个人简历</a></div></article>`;
  }
  function card(p) {
    return `<article class="roster-card" data-person="${e(p.name)}">${portrait(p, true)}<div class="card-info"><div class="card-name"><h3><a href="profile.html?id=${p.id}">${e(p.name)}</a></h3><span class="card-role">${e(p.title)}</span></div><p class="card-course">${e(p.course)}</p><p class="card-interests">${e(p.interests)}</p></div></article>`;
  }
  const field = (label, name, max, options = '') => `<label>${label}<input name="${name}" maxlength="${max}" ${options}></label>`;
  const visibility = name => `<label class="check field-visibility"><input type="checkbox" name="show_${name}" form="profile-form" checked><span>公开展示</span></label>`;
  const optional = (label, name, control, wide = false) => `<div class="profile-field${wide ? ' full' : ''}"><div class="field-heading"><label for="profile-${name}">${label}</label>${visibility(name)}</div>${control}</div>`;
  const required = (label, name, max, example, wide = false) => `<label class="${wide ? 'full' : ''}"><span>${label}<span class="required" aria-hidden="true"> *</span></span><input name="${name}" maxlength="${max}" required placeholder="${example}"></label>`;
  const shortField = (label, name, example) => optional(label, name, `<textarea id="profile-${name}" name="${name}" rows="3" data-limit="50" placeholder="${example}" aria-describedby="count-${name}"></textarea><span class="field-count" id="count-${name}" data-count="${name}">0 / 50</span>`, true);
  function editor(admin = false) {
    return `<form id="profile-form" class="form-grid" hidden>
      <input type="hidden" name="id"><input type="hidden" name="version">
      ${required('姓名', 'name', 60, '例：林知远')}${required('年级与专业', 'course', 160, '例：2025级 · 经济学')}
      ${required('研究兴趣', 'interests', 500, '例：劳动经济学、行为经济学', true)}
      ${shortField('个人简介', 'bio', '例：关注家庭决策与青年发展，喜欢从日常生活中发现经济学问题。')}
      ${shortField('竞赛成果', 'achievements', '例：校级经济学论文竞赛二等奖。')}
      ${optional('个人网站', 'website', '<input id="profile-website" name="website" type="url" maxlength="500" placeholder="例：https://example.com">')}
      ${optional('公开联系邮箱', 'publicEmail', '<input id="profile-publicEmail" name="publicEmail" type="email" maxlength="254" placeholder="例：student@example.com">')}
      ${admin ? field('协会职务', 'title', 80, 'placeholder="例：学术部成员"') + '<label>人员类别<select name="kind"><option value="member">协会成员</option><option value="faculty">指导老师</option></select></label>' + field('展示顺序（数字越小越靠前）', 'sortOrder', 6, 'type="number" min="0" max="999999"') : ''}
      <label class="check full"><input name="published" type="checkbox">在网站公开展示我的名片与简历</label>
      <p class="form-note full">红色星号为必填项。其他内容均为选填；勾选“公开展示”后才会对访客显示，取消勾选会保留已填写内容。展示设置随“保存资料”生效。</p>
      <div class="full form-actions"><button class="primary" type="submit">保存资料</button><a id="view-profile" class="secondary" target="_blank" rel="noopener">查看公开页面</a></div>
    </form><div id="upload-section" class="upload-grid" hidden>
      <form id="photo-form"><div class="field-heading"><h3>个人照片</h3>${visibility('photo')}</div><img id="photo-preview" class="upload-preview" alt="当前照片" hidden><label>选择照片<input type="file" name="file" accept="image/jpeg,image/png,image/webp" required></label><p class="form-note">JPG、PNG 或 WebP，最大 2 MB。新照片上传后会替换旧照片。</p><button class="secondary">上传照片</button></form>
      <form id="resume-form"><div class="field-heading"><h3>简历附件</h3>${visibility('resume')}</div><p id="resume-current" class="form-note">尚未上传附件</p><label>选择 PDF<input type="file" name="file" accept="application/pdf" required></label><p class="form-note">PDF，最大 5 MB。新简历上传后会替换旧简历。</p><button class="secondary">上传简历</button></form>
    </div>`;
  }
  const heading = (eyebrow, title, text) => `<div class="portal-heading"><span class="eyebrow">${eyebrow}</span><h1>${title}</h1><p>${text}</p></div>`;
  const notice = '<div id="notice" class="notice" role="status" aria-live="polite" hidden></div>';
  const userBar = `<div class="user-bar"><p id="user-summary" translate="no"></p><button id="logout" class="text-button">退出登录</button></div>`;
  return {
    publicPage(name, people, user) {
      let html = originals.get(name);
      if (name === 'people') html = html.replace('<!-- NEA_DIRECTORY -->', people.map(row).join('') || '<p>暂无公开的成员资料。</p>')
        .replace('<!-- NEA_PEOPLE_COUNT -->', `${people.filter(p => p.kind === 'member').length}位成员，${people.filter(p => p.kind === 'faculty').length}位指导老师。`);
      if (name === 'index') {
        const sheets = [];
        for (let i = 0; i < people.length; i += 10) sheets.push(`<div class="roster-sheet" role="group" aria-label="第${i / 10 + 1}页">${people.slice(i, i + 10).map(card).join('')}</div>`);
        html = html.replace('<!-- NEA_ROSTER -->', sheets.join('') || '<div class="roster-sheet"><p>暂无公开的成员资料。</p></div>');
      }
      return decorate(html, user);
    },
    profile(p, user) {
      const sections = [['个人简介','bio'],['竞赛成果','achievements']]
        .filter(([, key]) => p[key]).map(([label,key]) => `<section class="cv-section"><h2>${label}</h2><p>${e(p[key])}</p></section>`).join('');
      return shell(p.name, `<div class="portal-wrap"><a class="back-link" href="people.html">返回成员与导师</a><div class="cv-header">${portrait(p)}<div><span class="eyebrow">${e(p.title)}</span><h1>${e(p.name)}</h1><p>${e(p.course)}</p><p class="cv-interests">${e(p.interests)}</p><div class="cv-links">${p.website ? `<a href="${e(p.website)}" target="_blank" rel="noopener noreferrer">个人网站</a>` : ''}${p.publicEmail ? `<a href="mailto:${e(p.publicEmail)}">${e(p.publicEmail)}</a>` : ''}${p.resume ? `<a href="${e(p.resume)}">下载简历 PDF</a>` : ''}</div></div></div>${sections || '<p class="empty-state">这位成员尚未补充详细简历。</p>'}</div>`, user, false);
    },
    login(registration) {
      return shell('登录', `<div class="auth-layout"><section class="panel auth-panel"><h1>欢迎回来</h1><p class="muted">使用你的协会网站账号登录</p>${notice}<form id="login-form" class="stack-form">${field('用户名','username',32,'required autocomplete="username" placeholder="例：linzhiyuan"')}${field('密码','password',128,'type="password" required autocomplete="current-password" placeholder="请输入密码"')}<button class="primary">登录</button></form><p class="form-note">忘记密码？请联系协会管理员获取重置链接。</p>${registration ? '<details class="register"><summary>还没有账号？注册访问者账号</summary><form id="register-form" class="stack-form">' + field('用户名','username',32,'required autocomplete="username" placeholder="例：linzhiyuan"') + field('姓名 / 昵称','displayName',60,'required placeholder="例：林知远"') + field('密码（至少 12 位）','password',128,'type="password" minlength="12" required autocomplete="new-password" placeholder="请输入至少 12 位密码"') + '<p class="form-note">注册后身份为非协会访问者；会员资格需管理员确认。</p><button class="secondary">注册账号</button></form></details>' : ''}</section></div>`, null);
    },
    reset() {
      return shell('设置密码', `<div class="portal-wrap narrow">${heading('ACCOUNT ACCESS','设置账号密码','激活或重置账号后，请使用新密码登录。')}<section class="panel">${notice}<form id="reset-form" class="stack-form">${field('新密码（至少 12 位）','password',128,'type="password" minlength="12" required autocomplete="new-password"')}${field('再次输入新密码','confirm',128,'type="password" minlength="12" required autocomplete="new-password"')}<button class="primary">保存密码</button></form><a href="login.html" class="back-link">返回登录</a></section></div>`, null);
    },
    account(user) {
      return shell('个人中心', `<div class="portal-wrap">${userBar}${heading('MY PROFILE','个人中心','把你的经历与研究兴趣，整理成一张清晰的学术名片。')}${notice}<div id="visitor-note" class="panel empty-state" hidden><h2>你的账号已准备好</h2><p>当前身份尚未绑定会员资料。请联系管理员确认会员资格并绑定你的名片。</p></div><section class="panel">${editor()}</section><section class="panel security-panel"><h2>账号安全</h2><form id="password-form" class="form-grid">${field('当前密码','currentPassword',128,'type="password" required autocomplete="current-password"')}${field('新密码（至少 12 位）','password',128,'type="password" minlength="12" required autocomplete="new-password"')}<div class="full"><button class="secondary">修改密码</button><p class="form-note">修改成功后，所有设备都会退出登录。</p></div></form></section></div>`, user);
    },
    admin(user) {
      return shell('管理员后台', `<div class="portal-wrap">${userBar}${heading('ASSOCIATION ADMIN','管理后台','管理账号、会员资格与公开资料。')}${notice}<div class="admin-tabs" role="tablist" aria-label="管理项目"><button role="tab" aria-selected="true" aria-controls="users-panel" data-tab="users-panel">账号与权限</button><button role="tab" aria-selected="false" aria-controls="profiles-panel" data-tab="profiles-panel">成员资料</button><button role="tab" aria-selected="false" aria-controls="audit-panel" data-tab="audit-panel">操作记录</button></div>
      <section id="users-panel" role="tabpanel"><div class="panel"><div class="section-line"><h2>账号列表</h2><input id="user-search" aria-label="搜索账号" placeholder="搜索姓名或用户名"></div><div class="table-scroll"><table class="admin-table"><thead><tr><th>姓名 / 用户名</th><th>身份</th><th>会员资料</th><th>状态</th><th>操作</th></tr></thead><tbody id="users-body"></tbody></table></div></div><details class="panel"><summary>创建账号并生成激活链接</summary><form id="create-user-form" class="form-grid">${field('用户名','username',32,'required')}${field('姓名','displayName',60,'required')}<label>身份<select name="role"><option value="member">普通会员</option><option value="visitor">非协会访问者</option><option value="admin">管理员</option></select></label><label>绑定成员资料<select name="profileId" id="create-profile-select"></select></label><div class="full"><button class="primary">创建账号</button></div></form></details>
      <section id="user-editor" class="panel" hidden><h2>编辑账号</h2><form id="user-form" class="form-grid"><input name="id" type="hidden">${field('姓名 / 昵称','displayName',60,'required')}<label>身份<select name="role"><option value="member">普通会员</option><option value="visitor">非协会访问者</option><option value="admin">管理员</option></select></label><label>绑定成员资料<select name="profileId" id="edit-profile-select"></select></label><label class="check"><input type="checkbox" name="active">启用账号</label><div class="full"><button class="primary">保存账号设置</button></div></form><p class="form-note">更改权限、绑定资料或停用账号会使该账号的所有登录失效。访问者不能绑定成员资料。</p></section>
      <section id="token-result" class="panel" hidden><h2>一次性账号链接</h2><p>链接 1 小时内有效，只能使用一次。请通过已确认身份的渠道交给对应本人。</p><input id="token-url" readonly aria-label="激活或重置链接"><button id="copy-token" class="secondary">复制链接</button></section></section>
      <section id="profiles-panel" role="tabpanel" hidden><div class="panel"><div class="section-line"><h2>成员资料</h2><button id="new-profile" class="secondary">新增资料</button></div><label>选择成员<select id="profile-picker"></select></label>${editor(true)}</div></section>
      <section id="audit-panel" role="tabpanel" hidden><div class="panel"><h2>最近操作记录</h2><div class="table-scroll"><table class="admin-table"><thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th></tr></thead><tbody id="audit-body"></tbody></table></div></div></section></div>`, user);
    }
  };
}

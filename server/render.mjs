import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml as e } from './security.mjs';

export function renderer(root) {
  const originals = new Map(['index','people','contact','research','seminars'].map(name =>
    [name, readFileSync(join(root, `${name}.html`), 'utf8')]));
  const source = originals.get('contact');
  function decorate(html, user) {
    const link = `<a class="account-link" href="${user ? 'account.html' : 'login.html'}">${user ? '个人中心' : '登录'}</a>`;
    return html.replace('</head>', '<link rel="stylesheet" href="assets/account.css"></head>')
      .replace('</footer>', '<p class="filing" translate="no"><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">苏ICP备2026074433号-2</a></p></footer>')
      .replace('<button class="language-toggle"', link + '<button class="language-toggle"');
  }
  function shell(title, content, user, script = true) {
    return decorate(source.replace(/<title>.*?<\/title>/, `<title>${e(title)} · 南京大学经济学协会</title>`)
      .replace('data-initial="contact"', 'data-initial="portal"')
      .replace(/ aria-current="page"/g, '')
      .replace(/<main[\s\S]*?<\/main>/, `<main id="main" class="portal" tabindex="-1"><noscript><p class="notice error">账号功能需要启用 JavaScript。</p></noscript>${content.replace(/<form /g, '<form method="post" action="/api/form-unavailable" ')}</main>`)
      .replace(/<button class="language-toggle"[\s\S]*?<\/button>/, `<a class="account-link" href="${user ? 'account.html' : 'login.html'}">${user ? '个人中心' : '登录'}</a>`)
      .replace('<script src="assets/site.js"></script>', script ? '<script src="assets/account.js" defer></script>' : ''), user);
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
  const longField = (label, name, max = 4000) => `<label class="full">${label}<textarea name="${name}" rows="4" maxlength="${max}"></textarea></label>`;
  function editor(admin = false) {
    return `<form id="profile-form" class="form-grid" hidden>
      <input type="hidden" name="id"><input type="hidden" name="version">
      ${field('姓名', 'name', 60, 'required')}${field('年级与专业 / 单位与职务', 'course', 160)}
      ${admin ? field('协会职务', 'title', 80) + '<label>人员类别<select name="kind"><option value="member">协会成员</option><option value="faculty">指导老师</option></select></label>' : '<p class="form-note full">协会职务和会员资格由管理员维护。</p>'}
      ${field('研究兴趣', 'interests', 500)}${field('个人网站', 'website', 500, 'type="url" placeholder="https://"')}
      ${longField('个人简介', 'bio', 2000)}${longField('教育经历', 'education')}${longField('研究与项目', 'research')}${longField('论文、竞赛与其他成果', 'achievements')}
      ${field('公开联系邮箱（选填）', 'publicEmail', 254, 'type="email"')}
      ${admin ? field('展示顺序（数字越小越靠前）', 'sortOrder', 6, 'type="number" min="0" max="999999"') : ''}
      <label class="check full"><input name="published" type="checkbox">在网站公开展示我的名片与简历</label>
      <p class="form-note full">公开后，以上资料、照片及简历附件均可被未登录访客查看；请勿填写身份证号、住址等私人信息。</p>
      <div class="full form-actions"><button class="primary" type="submit">保存资料</button><a id="view-profile" class="secondary" target="_blank" rel="noopener">查看公开页面</a></div>
    </form><div id="upload-section" class="upload-grid" hidden>
      <form id="photo-form"><h3>个人照片</h3><img id="photo-preview" class="upload-preview" alt="当前照片" hidden><label>选择照片<input type="file" name="file" accept="image/jpeg,image/png,image/webp" required></label><p class="form-note">JPG、PNG 或 WebP，最大 2 MB。</p><button class="secondary">上传照片</button><button class="text-button" type="button" data-remove="photo">移除照片</button></form>
      <form id="resume-form"><h3>简历附件</h3><p id="resume-current" class="form-note">尚未上传附件</p><label>选择 PDF<input type="file" name="file" accept="application/pdf" required></label><p class="form-note">PDF，最大 5 MB。公开资料时附件也会公开。</p><button class="secondary">上传简历</button><button class="text-button" type="button" data-remove="resume">移除附件</button></form>
    </div>`;
  }
  const heading = (eyebrow, title, text) => `<div class="portal-heading"><span class="eyebrow">${eyebrow}</span><h1>${title}</h1><p>${text}</p></div>`;
  const notice = '<div id="notice" class="notice" role="status" aria-live="polite" hidden></div>';
  const userBar = `<div class="user-bar"><p id="user-summary"></p><nav><a href="people.html">成员页面</a><a href="account.html">个人中心</a><a id="admin-link" href="admin.html" hidden>管理后台</a><button id="logout" class="text-button">退出登录</button></nav></div>`;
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
      const sections = [['个人简介','bio'],['教育经历','education'],['研究与项目','research'],['论文、竞赛与其他成果','achievements']]
        .filter(([, key]) => p[key]).map(([label,key]) => `<section class="cv-section"><h2>${label}</h2><p>${e(p[key])}</p></section>`).join('');
      return shell(p.name, `<div class="portal-wrap"><a class="back-link" href="people.html">返回成员与导师</a><div class="cv-header">${portrait(p)}<div><span class="eyebrow">${e(p.title)}</span><h1>${e(p.name)}</h1><p>${e(p.course)}</p><p class="cv-interests">${e(p.interests)}</p><div class="cv-links">${p.website ? `<a href="${e(p.website)}" target="_blank" rel="noopener noreferrer">个人网站</a>` : ''}${p.publicEmail ? `<a href="mailto:${e(p.publicEmail)}">${e(p.publicEmail)}</a>` : ''}${p.resume ? `<a href="${e(p.resume)}">下载简历 PDF</a>` : ''}</div></div></div>${sections || '<p class="empty-state">这位成员尚未补充详细简历。</p>'}</div>`, user, false);
    },
    login(registration) {
      return shell('登录', `<div class="auth-layout"><div class="auth-intro">${heading('NEA · MEMBERS', '从这里，<br>继续你的学术旅程。', '维护个人简历，让共同的研究兴趣带来更多交流。')}<a href="index.html" class="back-link">返回协会首页</a></div><section class="panel auth-panel"><h2>欢迎回来</h2><p class="muted">使用你的协会网站账号登录</p>${notice}<form id="login-form" class="stack-form">${field('用户名','username',32,'required autocomplete="username"')}${field('密码','password',128,'type="password" required autocomplete="current-password"')}<button class="primary">登录</button></form><p class="form-note">忘记密码？请联系协会管理员获取重置链接。</p>${registration ? '<details class="register"><summary>还没有账号？注册访问者账号</summary><form id="register-form" class="stack-form">' + field('用户名','username',32,'required autocomplete="username"') + field('姓名 / 昵称','displayName',60,'required') + field('密码（至少 12 位）','password',128,'type="password" minlength="12" required autocomplete="new-password"') + '<p class="form-note">注册后身份为非协会访问者；会员资格需管理员确认。</p><button class="secondary">注册账号</button></form></details>' : ''}</section></div>`, null);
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

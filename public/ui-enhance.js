// 渐进式 UI 交互增强模块（零侵入，不影响任何核心业务逻辑）

const EYE_OPEN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.52 13.52 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';

// 1. 登录页密码显隐切换
const passwordInput = document.querySelector('#accessPassword');
const passwordToggle = document.querySelector('#togglePassword');
if (passwordInput && passwordToggle) {
  passwordToggle.addEventListener('click', () => {
    const visible = passwordInput.type === 'text';
    passwordInput.type = visible ? 'password' : 'text';
    passwordToggle.setAttribute('aria-pressed', String(!visible));
    passwordToggle.setAttribute('aria-label', visible ? '显示密码' : '隐藏密码');
    passwordToggle.innerHTML = visible ? EYE_OPEN : EYE_CLOSED;
    passwordInput.focus({ preventScroll: true });
  });
}

// 2. 卡片指针微光追踪（事件委托，兼容动态渲染的项目卡片）
const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
if (!prefersReducedMotion) {
  let pendingFrame = 0;
  document.addEventListener('pointermove', (event) => {
    const card = event.target?.closest?.('.login-card, .home-project-card');
    if (!card || pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${Math.round(event.clientX - rect.left)}px`);
      card.style.setProperty('--my', `${Math.round(event.clientY - rect.top)}px`);
    });
  }, { passive: true });
}

// 3. 顶栏滚动景深感知
const topbar = document.querySelector('.topbar');
const workspace = document.querySelector('#workspacePage');
if (topbar) {
  const syncTopbar = () => {
    const scrollTop = Math.max(window.scrollY || 0, workspace?.scrollTop || 0);
    topbar.dataset.scrolled = scrollTop > 10 ? 'true' : 'false';
  };
  window.addEventListener('scroll', syncTopbar, { passive: true });
  workspace?.addEventListener('scroll', syncTopbar, { passive: true });
  syncTopbar();
}

// 4. 工作台四段式流程滚动感知 + 点击标尺平滑跳转
const sections = [...document.querySelectorAll('.workflow-section')];
if (sections.length) {
  const activateSection = (target) => {
    for (const section of sections) {
      section.dataset.activeStep = section === target ? 'true' : 'false';
    }
  };
  activateSection(sections[0]);

  for (const section of sections) {
    const marker = section.querySelector('.section-marker');
    if (marker) {
      marker.title = '点击定位到此步骤';
      marker.addEventListener('click', () => {
        section.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
        activateSection(section);
      });
    }
  }

  if ('IntersectionObserver' in window) {
    const ratios = new Map(sections.map((section) => [section, 0]));
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        ratios.set(entry.target, entry.isIntersecting ? entry.intersectionRatio : 0);
      }
      let best = null;
      let bestRatio = 0;
      for (const [section, ratio] of ratios) {
        if (ratio > bestRatio) {
          bestRatio = ratio;
          best = section;
        }
      }
      if (best) activateSection(best);
    }, {
      threshold: [0.1, 0.25, 0.5, 0.75],
      rootMargin: '-72px 0px -30% 0px',
    });

    for (const section of sections) observer.observe(section);
  }
}

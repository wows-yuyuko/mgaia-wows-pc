(() => {
  if (window.__wdInjected) {
    window.__wdMount && window.__wdMount()
    return
  }
  window.__wdInjected = true

  const TEXT = {
    'zh-CN': { group: '本地功能', live: '实时战绩', replay: '回放分析' },
    'zh-TW': { group: '本地功能', live: '即時戰績', replay: '回放分析' },
    en: { group: 'Local', live: 'Live stats', replay: 'Replay analysis' },
    ja: { group: 'ローカル機能', live: 'リアルタイム戦績', replay: 'リプレイ分析' },
    ko: { group: '로컬 기능', live: '실시간 전적', replay: '리플레이 분석' }
  }

  function labels() {
    const lang = (document.documentElement.lang || 'zh-CN').toLowerCase()
    if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk')) return TEXT['zh-TW']
    if (lang.startsWith('en')) return TEXT.en
    if (lang.startsWith('ja')) return TEXT.ja
    if (lang.startsWith('ko')) return TEXT.ko
    return TEXT['zh-CN']
  }

  function icon(kind) {
    if (kind === 'live') {
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 3h4v18H3zm7 5h4v13h-4zm7 5h4v8h-4z"/></svg>'
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M5 3h14a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm5 4v10l7-5z"/></svg>'
  }

  function host() {
    return document.querySelector('.mn-drawer .mn-nav')
      || document.querySelector('.app-sidebar .sidebar-nav')
      || document.querySelector('.app-sidebar nav')
      || document.querySelector('.app-sidebar')
  }

  function item(kind, text) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'sidebar-item wd-local-item'
    btn.dataset.kind = kind
    btn.innerHTML = '<span class="sidebar-icon">' + icon(kind) + '</span><span class="sidebar-label"></span>'
    btn.querySelector('.sidebar-label').textContent = text
    btn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const inDrawer = !!btn.closest('.mn-drawer')
      if (inDrawer) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
      if (window.wowsDesktop && window.wowsDesktop.openLocal) window.wowsDesktop.openLocal(kind)
    })
    return btn
  }

  function build() {
    const text = labels()
    const group = document.createElement('div')
    group.id = 'wd-local'
    group.className = 'nav-group nav-group--local'
    const title = document.createElement('div')
    title.className = 'nav-group-title'
    title.textContent = text.group
    const items = document.createElement('div')
    items.className = 'nav-group-items'
    items.appendChild(item('live', text.live))
    items.appendChild(item('replay', text.replay))
    group.appendChild(title)
    group.appendChild(items)
    return group
  }

  // NavList 的分组样式由 Vue 限定作用域，跟随当前站点生成的属性。
  function syncGroupStyle(target, group) {
    const native = target.querySelector('.nav-group:not(#wd-local) .nav-group-title')
    if (!native) return
    const scopes = native.getAttributeNames().filter(name => name.startsWith('data-v-'))
    for (const el of [group, ...group.querySelectorAll('.nav-group-title, .nav-group-items')]) {
      for (const name of scopes) {
        if (!el.hasAttribute(name)) el.setAttribute(name, '')
      }
    }
  }

  function mount() {
    const target = host()
    if (!target) {
      console.warn('[wows-desktop] 没有找到左侧菜单，未加入本地功能入口')
      return
    }
    let group = document.getElementById('wd-local')
    if (!group) group = build()
    syncGroupStyle(target, group)
    const home = target.querySelector(':scope > .nav-group--home')
    if (home) {
      if (home.nextElementSibling !== group) home.after(group)
    } else if (target.firstElementChild !== group) {
      target.insertBefore(group, target.firstElementChild)
    }
    const text = labels()
    const title = group.querySelector('.nav-group-title')
    if (title && title.textContent !== text.group) title.textContent = text.group
    const live = group.querySelector('[data-kind="live"] .sidebar-label')
    const replay = group.querySelector('[data-kind="replay"] .sidebar-label')
    if (live && live.textContent !== text.live) live.textContent = text.live
    if (replay && replay.textContent !== text.replay) replay.textContent = text.replay
    reportRect()
    reportTheme()
  }

  function contentRect() {
    const el = document.querySelector('.app-body') || document.querySelector('.app-content') || document.querySelector('main')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  }

  function reportRect() {
    const rect = contentRect()
    if (rect && window.wowsDesktop && window.wowsDesktop.reportRect) window.wowsDesktop.reportRect(rect)
  }

  // 白天/黑夜：网站在 html 上加 .dark，设置存在 localStorage wows_replay_settings.darkMode
  function readTheme() {
    const root = document.documentElement
    if (root.classList.contains('dark') || (document.body && document.body.classList.contains('dark'))) return 'dark'
    try {
      const s = JSON.parse(localStorage.getItem('wows_replay_settings') || '{}')
      if (s && s.darkMode === true && !root.classList.contains('light')) return 'dark'
    } catch (_) {}
    return 'light'
  }

  let lastTheme = ''
  function reportTheme(force) {
    const theme = readTheme()
    if (!force && theme === lastTheme) return
    lastTheme = theme
    if (window.wowsDesktop && window.wowsDesktop.reportTheme) window.wowsDesktop.reportTheme(theme)
  }

  function setActive(kind) {
    document.documentElement.classList.toggle('wd-local-on', !!kind)
    document.querySelectorAll('.wd-local-item').forEach((el) => {
      el.classList.toggle('sidebar-item--active', !!kind && el.dataset.kind === kind)
    })
  }

  window.__wdMount = mount
  window.__wdReport = () => { reportRect(); reportTheme() }

  document.addEventListener('click', (event) => {
    const itemEl = event.target && event.target.closest && event.target.closest('.sidebar-item, .sidebar-nav a, .mn-nav a')
    if (!itemEl || itemEl.classList.contains('wd-local-item')) return
    if (window.wowsDesktop && window.wowsDesktop.closeLocal) window.wowsDesktop.closeLocal()
  }, true)

  // 主题按钮或设置里切换后，等网站更新完 DOM 再读主题
  document.addEventListener('click', () => {
    setTimeout(() => reportTheme(), 0)
    setTimeout(() => reportTheme(), 150)
  }, true)

  window.addEventListener('resize', () => { mount() })
  window.addEventListener('storage', () => { reportTheme() })
  window.addEventListener('hashchange', () => {
    if (window.wowsDesktop && window.wowsDesktop.closeLocal) window.wowsDesktop.closeLocal()
  })

  const observer = new MutationObserver(() => {
    if (mount.timer) return
    mount.timer = requestAnimationFrame(() => {
      mount.timer = 0
      mount()
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })

  const themeObserver = new MutationObserver(() => reportTheme())
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
  if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] })

  // 左侧菜单收起/展开、内容区尺寸变化时也重新上报
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => reportRect())
    const watch = () => {
      const el = document.querySelector('.app-body')
      if (el && !el.__wdObserved) { el.__wdObserved = true; ro.observe(el) }
    }
    watch()
    setInterval(watch, 2000)
  }

  window.wowsDesktop?.onLiveHint?.(active => {
    document.documentElement.classList.toggle('wd-battle', active)
  })
  if (window.wowsDesktop && window.wowsDesktop.onLocalState) {
    window.wowsDesktop.onLocalState((state) => setActive(state && state.visible ? state.kind : ''))
  }

  mount()
})()

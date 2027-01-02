const replayDesktop = (() => {
  const desktop = window.wowsDesktop

  function observeLayout(callback) {
    desktop.onHostLayout(callback)
    desktop.requestHostLayout()
  }

  async function pick(show, merge = false) {
    const file = await desktop.pickReplay(merge ? 'merge' : 'single')
    if (file) await show(desktop.analyzeReplay(file), file)
  }

  async function batch(files, show) {
    const paths = files ? await desktop.dropped(files) : await desktop.pickReplay('batch')
    if (!paths.length) return
    const errors = []
    for (const file of paths) {
      const result = await desktop.analyzeReplay(file)
      if (result.ok) await show(result)
      else errors.push(file.split(/[\\/]/).pop() + '：' + result.message)
    }
    return { count: paths.length, errors }
  }

  return {
    observeLayout, pick, batch,
    snapshot: () => desktop.snapshot(),
    copy: file => desktop.copyReplay(file),
    recent: () => desktop.recentReplays(),
    clearRecent: () => desktop.clearRecent(),
    open: file => desktop.analyzeReplay(file),
    sample: () => desktop.analyzeSample(),
    replayStats: payload => desktop.replayStats(payload),
    onReplayStats: cb => desktop.onReplayStats(cb),
    openRecord: payload => desktop.openRecord(payload)
  }
})()

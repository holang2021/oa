(async function () {
  const params = new URLSearchParams(window.location.search)
  const code = params.get('code')
  const state = params.get('state')
  const savedState = localStorage.getItem('wecom_oauth_state')
  localStorage.removeItem('wecom_oauth_state')
  history.replaceState(null, '', location.pathname)
  document.getElementById('retry').addEventListener('click', () => location.replace('/login'))

  function showError(msg) {
    document.getElementById('spinner').style.display = 'none'
    document.getElementById('title').textContent = '登录失败'
    document.getElementById('status').textContent = ''
    document.getElementById('error').textContent = msg
    document.getElementById('error').classList.add('show')
    document.getElementById('retry').classList.add('show')
  }

  function showStatus(text) {
    document.getElementById('status').textContent = text
  }

  if (!code) {
    showError('缺少授权码，请从企业微信工作台重新打开应用')
    return
  }

  if (!state || state !== savedState) {
    showError('安全校验失败（state 不匹配），请重新登录')
    return
  }

  showStatus('正在获取身份信息...')

  try {

    const res = await fetch('/api/v1/auth/wecom/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })

    const data = await res.json()

    if (data.code !== 0 || !data.data?.token) {
      showError(data.message || '身份验证失败，请重试')
      return
    }

    showStatus('登录成功，正在跳转...')

    localStorage.setItem('oa_token', data.data.token)
    localStorage.setItem('oa_user', JSON.stringify(data.data.user))

    document.getElementById('title').textContent = '登录成功'
    document.getElementById('spinner').style.display = 'none'

    setTimeout(() => {
      window.location.href = '/'
    }, 600)

  } catch (err) {
    showError('网络错误：无法连接到服务器，请检查网络后重试')

  }
})()

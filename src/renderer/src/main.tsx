import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { DetachedMonitor } from './components/DetachedMonitor'
import { DetachedWidget } from './components/DetachedWidget'
import './styles/theme.css'
import { APP_NAME } from './lib/brand'
import { installI18n } from './lib/i18n'

document.title = APP_NAME
installI18n()

const container = document.getElementById('root')
if (!container) throw new Error('未找到根节点 #root')

const params = new URLSearchParams(window.location.search)
const view = params.get('view')
const dir = params.get('dir') === 'out' ? 'out' : 'in'
const widgetId = params.get('id') ?? ''

const content =
  view === 'monitor' ? (
    <DetachedMonitor dir={dir} />
  ) : view === 'widget' && widgetId ? (
    <DetachedWidget id={widgetId} />
  ) : (
    <App />
  )

ReactDOM.createRoot(container).render(<React.StrictMode>{content}</React.StrictMode>)

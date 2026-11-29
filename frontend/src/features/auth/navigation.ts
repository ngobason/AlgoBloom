import { useSyncExternalStore } from 'react'

export function navigate(path: string, replace = false) {
  if (window.location.hash === `#${path}`) return
  if (replace) {
    window.history.replaceState(null, '', `#${path}`)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else window.location.hash = path
}

const subscribe = (listener: () => void) => {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}
const getPath = () => window.location.hash.slice(1) || '/'

export function usePath() {
  return useSyncExternalStore(subscribe, getPath, () => '/')
}

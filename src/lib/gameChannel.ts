import type { GameChannel } from '../api/uex'

const CHANNEL_KEY = 'sc-hauling-game-channel'

export function loadGameChannel(): GameChannel {
  try {
    const raw = localStorage.getItem(CHANNEL_KEY)
    if (raw === 'ptu' || raw === 'live') return raw
  } catch {
    /* private mode */
  }
  return 'live'
}

export function saveGameChannel(channel: GameChannel): void {
  try {
    localStorage.setItem(CHANNEL_KEY, channel)
  } catch {
    /* private mode */
  }
}

export function channelLabel(channel: GameChannel): string {
  return channel === 'ptu' ? 'PTU' : 'LIVE'
}

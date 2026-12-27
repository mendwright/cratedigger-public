export type FriendSource = 'friend' | 'friend2'

export const FRIEND_NAMES: Record<FriendSource, string> = {
  friend: 'Friend',
  friend2: 'Friend 2'
}

export const FRIEND_SOURCES: readonly FriendSource[] = ['friend', 'friend2']

// Celular: the office in the phone's browser (Configurações → Celular).

/** A phone that opened the office with a code and may come back without one. */
export interface MobilePhone {
  id: string
  /** The name the phone has on Tailscale, or its system ("iPhone"). */
  name: string
  addedAt: number
  seenAt: number
  /** The office is open on it now. */
  online: boolean
  /** It asked for notifications. */
  push: boolean
}

export interface MobileState {
  /** "Ativar mobile". */
  on: boolean
  /** on, and Tailscale is still publishing the address. */
  starting: boolean
  /** Where the phone opens the office; missing while it is not reachable. */
  url?: string
  /** Why there is no address, with what to do. */
  error?: string
  /** A Tailscale page that fixes `error`. */
  link?: string
  phones: MobilePhone[]
}

/** The QR code on the screen: opens the office on one phone, once. Goes only to this computer's window. */
export interface MobileOffer {
  code: string
  /** The address with the code after `#`, which the browser never sends over the network. */
  url: string
  expiresAt: number
}

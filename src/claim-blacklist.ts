/**
 * Rooms we never claim, even when they rank as candidates. To add one, put its name here with
 * why; to claim it again, take it out.
 */
export const CLAIM_BLACKLIST: Record<string, string> = {
    W54S42: 'Eltee wants to expand into this region',
    W54S41: 'Eltee wants to expand into this region',
}

/** Whether a room is on the claim blacklist */
export function isClaimBlacklisted(roomName: string): boolean {
    return roomName in CLAIM_BLACKLIST
}

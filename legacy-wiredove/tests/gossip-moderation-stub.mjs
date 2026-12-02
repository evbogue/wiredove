// Stand-in for moderation.js for the gossip test: nobody is blocked.
export const isBlockedAuthor = async () => false
export const getModerationState = async () => ({ blockedAuthors: [] })

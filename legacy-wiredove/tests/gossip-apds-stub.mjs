// Stand-in for the 'apds' store for the gossip test. sendTry never touches
// the store; only the untriggered receive handlers do.
export const apds = {}

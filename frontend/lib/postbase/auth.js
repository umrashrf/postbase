/**
 * A wrapper around better-auth/client's createAuthClient
 * that adds Firebase-like helpers:
 * - onAuthStateChanged(callback)
 * - getIdToken()
 * - currentUser
 */
export function createAuthClient(
    betterAuthClient,
    poll = !!( // only poll on client side because ssr is also calling this function on server side
        (typeof window !== 'undefined' &&
            window.document && window.document.createElement)
    )) {
    // Track current user state
    let db = null;
    let notifier = null;
    let currentUser = null;
    const subscribers = new Set();

    const timeoutMs = 5_000;
    let active;

    function setDB(dbRef) {
        db = dbRef;
        checkSession();
    }

    function notifySubscribers(user) {
        for (const cb of subscribers) {
            try {
                cb(user);
            } catch (err) {
                console.error("Error in onAuthStateChanged listener:", err);
            }
        }
    }

    // Poll for session changes (adjust interval as needed)
    async function checkSession() {
        if (active) {
            const elapsed = Date.now() - active.startedAt;

            if (elapsed < timeoutMs) return; // Still running within its timeout.

            active.controller.abort(); // Timed out
        }

        const controller = new AbortController();
        const request = { controller, startedAt: Date.now() };
        active = request;

        let newUser = null;
        try {
            const { data, error } = await betterAuthClient.getSession({
                fetchOptions: {
                    signal: controller.signal,
                },
            });
            if (error) throw error;
            newUser = data?.user ?? null;
        } catch (err) {
            if (!controller.signal.aborted) {
                console.error("Error checking session:", err);
            }
        } finally {
            // Don't clear a newer request if one has replaced this one.
            if (active === request) active = undefined;
        }

        // if user is not logged in
        if (!newUser) {
            if (!poll && pollTimer) {
                clearInterval(pollTimer);
                pollTimer = null;
            }
        } else {
            // if user is logged in

            newUser.uid = newUser.id;

            let called = false;

            if (!notifier) {
                if (!poll && pollTimer) {
                    clearInterval(pollTimer);
                    pollTimer = null;
                }
                if (db) {
                    notifier = db
                        .collection('users')
                        .doc(newUser.id)
                        .onSnapshot(doc => {
                            if (!doc) return;

                            // this will run each time there is update on user
                            const userObj = {
                                id: doc.id,
                                uid: doc.id,
                                ...doc.data(),
                            };
                            if (!userObj.hasOwnProperty('name')) {
                                if (currentUser && currentUser.hasOwnProperty('firstName') && currentUser?.firstName) {
                                    userObj.name = currentUser?.firstName;
                                    if (currentUser.hasOwnProperty('lastName')) {
                                        userObj.name += ' ' + currentUser?.lastName;
                                    }
                                } else if (newUser && newUser.hasOwnProperty('firstName') && newUser?.firstName) {
                                    userObj.name = newUser?.firstName;
                                    if (newUser.hasOwnProperty('lastName') && newUser?.lastName) {
                                        userObj.name += ' ' + newUser?.lastName;
                                    }
                                }
                            }
                            if (!userObj.hasOwnProperty('emailVerified')) {
                                if (currentUser) {
                                    userObj.emailVerified = currentUser?.emailVerified;
                                } else if (newUser) {
                                    userObj.emailVerified = newUser?.emailVerified;
                                }
                            }
                            notifySubscribers(userObj);
                            called = true;
                        }, err => {
                            console.error('users snapshot wasn\'t setup', err);
                        });
                }
            }

            try {
                if (JSON.stringify(newUser) !== JSON.stringify(currentUser)) {
                    currentUser = newUser;
                    if (currentUser) {
                        currentUser.getIdToken = getIdToken;
                    }
                    if (poll) {
                        notifySubscribers(currentUser);
                    } else {
                        setTimeout(() => {
                            if (!called) {
                                notifySubscribers(currentUser);
                                called = true;
                            }
                        }, 2000);
                    }
                }
            } catch (err) {
                console.error("Error notifying auth subscribers:", err);
            }
        }
    }

    // Simple polling loop (every 5 seconds by default)
    const POLL_INTERVAL = 2000;
    let pollTimer;
    if (poll || !notifier) pollTimer = setInterval(checkSession, POLL_INTERVAL);

    /**
     * Adds a listener for auth state changes.
     * Returns an unsubscribe function (for React/Preact useEffect cleanup).
     */
    function onAuthStateChanged(callback) {
        subscribers.add(callback);

        // Immediately invoke with current user
        (async () => {
            const { data } = await betterAuthClient.getSession();
            const newUser = data?.user ?? null;
            if (newUser) {
                newUser.uid = newUser.id;
            }
            currentUser = newUser;
            if (currentUser) {
                currentUser.getIdToken = getIdToken;
            }
            try {
                callback(newUser);
            } catch (err) {
                console.error("Error in onAuthStateChanged listener:", err);
            }
        })();

        // Return unsubscribe
        return () => {
            subscribers.delete(callback);
            if (subscribers.size === 0) {
                if (poll) {
                    clearInterval(pollTimer);
                    pollTimer = null;
                }
                if (notifier) {
                    notifier(); // unsubscribe/close websocket
                    notifier = null;
                }
            }
        };
    }

    /**
     * Firebase-like getIdToken() equivalent.
     * Returns the current access token (JWT) if a session exists.
     */
    async function getIdToken(refresh = false) {
        const { data } = await betterAuthClient.getSession();
        const token =
            data?.session?.token ?? data?.session?.token ?? null;
        return token;
    }

    async function getBetterAuthToken() {
        const authToken = window.sessionStorage.getItem('authToken');
        if (authToken) {
            return authToken;
        }
        const { data } = await betterAuthClient.getSession();
        if (data && data.hasOwnProperty('session') && data.session?.token) {
            window.sessionStorage.setItem('authToken', data.session?.token);
            return data.session?.token;
        }
        return null;
    }

    const signOut = (...args) => {
        const authToken = window.sessionStorage.getItem('authToken');
        if (authToken) {
            window.sessionStorage.removeItem('authToken');
        }
        // at the end because it can trigger navigation
        betterAuthClient.signOut(...args);
    }

    // Return wrapped client with added helpers and dynamic currentUser getter
    return {
        ...betterAuthClient,

        /**
         * Returns the most recent known user (Firebase-like).
         * This does not fetch the server — it reflects the last known session state.
         */
        get currentUser() {
            return currentUser;
        },

        setDB,
        onAuthStateChanged,
        getBetterAuthToken,
        signOut,
    };
}

/**
 * A wrapper around better-auth/client's createAuthClient
 * that adds Firebase-like helpers:
 * - onAuthStateChanged(callback)
 * - getIdToken()
 * - currentUser
 */
export function createAuthClient(betterAuthClient) {
    // Track current user state
    let lastCheck = null;
    let newUser = null;
    let currentUser = null;
    const subscribers = new Set();

    function notifySubscribers(user) {
        for (const cb of subscribers) {
            try {
                cb(user);
            } catch (err) {
                console.error("Error in onAuthStateChanged listener:", err);
            }
        }
    }

    // TODO: Call this when any http request response is 'forbidden'
    async function checkSession(callback = null) {
        // Avoid checking session if last check was 60 seconds ago
        if (lastCheck) {
            const elapsed = Date.now() - lastCheck;
            if (elapsed < 60_000) {
                if (callback) {
                    callback(newUser);
                }
                return currentUser;
            }
        }

        try {
            const { data, error } = await betterAuthClient.getSession();
            if (error) throw error;
            newUser = data?.user ?? null;
        } catch (err) {
            console.error("Error checking session:", err);
        }

        lastCheck = Date.now();

        let notifySubscribersCalled = false;

        if (newUser) {
            try {
                if (JSON.stringify(newUser) !== JSON.stringify(currentUser)) {
                    if (!newUser.hasOwnProperty('uid')) {
                        newUser.uid = newUser.id;
                    }
                    if (!newUser.hasOwnProperty('getIdToken')) {
                        newUser.getIdToken = getIdToken;
                    }
                    currentUser = newUser;
                    notifySubscribers(currentUser);
                    notifySubscribersCalled = true;
                }
            } catch (err) {
                console.error("Error notifying auth subscribers:", err);
            }
        }

        if (callback && !notifySubscribersCalled) {
            callback(newUser);
        }

        return newUser;
    }

    /**
     * Adds a listener for auth state changes.
     * Returns an unsubscribe function (for React/Preact useEffect cleanup).
     */
    function onAuthStateChanged(callback) {
        subscribers.add(callback);

        checkSession(callback);

        // Return unsubscribe
        return () => {
            subscribers.delete(callback);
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

        onAuthStateChanged,
        getBetterAuthToken,
        signOut,
    };
}

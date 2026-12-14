/**
 * Whether this is a development build: built with `electron-vite build --mode dev-tools`, as the
 * dev repo's start.cmd and the app tests do. Public builds (the public start.cmd, releases) are
 * built without it. Only developer switches depend on it, such as turning the usage log off.
 * Set in electron.vite.config.ts; undefined (so false) in unit tests.
 */
declare const __OBELUS_DEV__: boolean | undefined

/** The phone app's build (commit and time), set in vite.mobile.config.ts; empty elsewhere. */
declare const __OBELUS_BUILD__: string | undefined
export const BUILD_LABEL: string = typeof __OBELUS_BUILD__ === 'string' ? __OBELUS_BUILD__ : ''

export const DEV_BUILD: boolean = typeof __OBELUS_DEV__ !== 'undefined' && __OBELUS_DEV__ === true

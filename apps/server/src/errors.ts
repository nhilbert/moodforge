// What the services refuse; the API turns it into an answer (http/errors.ts).

/** What was asked for is not there. */
export class NotFound extends Error {}
/** It was there and the GM deleted it: a device that still holds it must not bring it back. */
export class Deleted extends Error {}
/** It cannot be done as things stand; the message says why. */
export class Conflict extends Error {}

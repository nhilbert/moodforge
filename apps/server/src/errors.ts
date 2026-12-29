// What the services refuse; the API turns it into an answer (http/errors.ts).

/** What was asked for is not there. */
export class NotFound extends Error {}
/** It cannot be done as things stand; the message says why. */
export class Conflict extends Error {}

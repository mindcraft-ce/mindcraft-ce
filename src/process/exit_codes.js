/**
 * The code an agent's process ends with when the Minecraft server never let it in, for a reason that can pass by
 * itself: nothing answers there, or it is starting, stopping or full. Every other failure ends it with 1. (75 is the
 * usual code for "try again later", EX_TEMPFAIL.)
 */
export const SERVER_AWAY = 75;

export const MAX_COMMAND_BYTES=256*1024;
// A legal 8,192-box studio uses about 1.4 MiB with long JSON coordinates.
export const MAX_STUDIO_COMMAND_BYTES=2*1024*1024;
// Allow full studio snapshots while still retiring clients that stop reading.
export const MAX_SOCKET_BACKPRESSURE_BYTES=4*1024*1024;

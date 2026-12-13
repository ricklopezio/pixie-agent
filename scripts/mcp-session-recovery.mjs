/** Retry only an explicit unknown-session rejection, which precedes tool execution. */
export async function withSessionRecovery(request, reconnect) {
  try { return await request(); }
  catch (error) {
    const message=error instanceof Error?error.message:'';
    if (!/404/.test(message) || !/Session not found/.test(message)) throw error;
    await reconnect();
    return request();
  }
}

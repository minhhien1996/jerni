// The tests start and destroy heq servers on the same ports in every test.
// Since Node 19 the global HTTP agent keeps sockets alive, so a later test
// would reuse a socket to an already destroyed server and wait for got's
// retry back-off. Use fresh connections, as separate processes would.
const http = require("http");

http.globalAgent = new http.Agent({ keepAlive: false });

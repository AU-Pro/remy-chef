import { openDatabase } from "./db"
import { initializeSeed } from "./db/seed"
import { listen } from "./routes/listen"
import { startCryoScan } from "./routes/cryo"
import { startT3Sync } from "./routes/t3"

const db = openDatabase()
initializeSeed(db)
const server = listen(db, Number(process.env.REMY_PORT ?? 4310))
server.on("listening", () => {
  const stopCryoScan = startCryoScan(db)
  server.once("close", stopCryoScan)
  server.once("close", startT3Sync(db))
  const addr = server.address()
  if (addr && typeof addr !== "string")
    console.log("Remy 已就绪 http://127.0.0.1:" + addr.port)
})
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => server.close(() => db.close()))

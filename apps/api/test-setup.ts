import { afterAll } from "bun:test"

// Bun loads .env into tests too, so without this a test could write into the live bot's data.
const dataDir = (await Bun.$`mktemp -d`.text()).trim()
Bun.env.DATA_DIR = dataDir
// Nor may a test reach this machine's Docker, where the live bot's containers are.
Bun.env.DOCKER_HOST = `unix://${dataDir}/no-docker.sock`
afterAll(async () => {
	await Bun.$`rm -rf ${dataDir}`.quiet()
})

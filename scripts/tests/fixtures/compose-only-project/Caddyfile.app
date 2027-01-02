# Parent-owned application route policy for the Compose-only fixture.
# Mounted at /etc/caddy/Caddyfile.app and imported by the shared Caddyfile.

handle /api/* {
	import app_proxy
}

handle {
	respond "compose-only fixture" 200
}

# Desktop inbox extension (v1, 2026-11-13)

The existing paired phone initiates all HTTPS requests, using the existing pinned desktop certificate, X-SendInfo-Device and Bearer token. No re-pairing or phone listening port is required. Desktop sends only to paired devices other than itself.

- POST `/v1/status` retains version/deviceId/paired and adds `capabilities:["desktop-inbox-v1"]`, `serverTime` (ms).
- POST `/v1/inbox` body `{}` returns `{version:1, messages:[...]}` (up to 8 pending items, no long polling). Calling this endpoint advertises support to desktop. Poll every ~3 seconds while connection service and receiving are enabled; serialize polling independently of outgoing uploads.
- Each message has the existing v1 fields `id,sourceDeviceId,targetDeviceId,kind,createdAt,expiresAt,title,body,fileName,mimeType,size`, plus `sha256` (empty for text). `kind` is text or file, `expiresAt` is 0. Max body 32000 UTF-16 units and UTF-8 128 KiB. Clients should bound response at 2 MiB.
- GET `/v1/inbox/{id}/file` returns the original binary stream, Content-Length, application/octet-stream. Check size and SHA-256 before publishing. Restart incomplete downloads from byte 0. Max desktop outbound file 256 MiB.
- POST `/v1/inbox/{id}/ack` body `{status:"delivered",sha256:"..."}` only AFTER durable receipt. For text sha256 may be empty. Returns `{id,status:"delivered"}`; duplicate ack is safe. Remember source/id locally to avoid duplicate files/text if ack is lost.
- To report a terminal failure use ack `{status:"failed",error:"readable reason"}`. This stops retries until desktop user retries; no other device is affected. Desktop cancellation/revocation makes unavailable items 404/401.

All inbox access is scoped to the authenticated phone. Cross-device IDs return 404. Old phone apps keep incoming-to-desktop operation unchanged and desktop labels them as not yet supporting receipt until first inbox poll. Queue status stays "queued" until durable acknowledgement; merely polling or downloading is not delivery.

Implementation owners: DtKit chat owns desktop code; SendInfo chat owns Android code. This extension is separate from phone-to-phone v2.

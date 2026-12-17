# FRUVELLA Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Permanent Identity Anchoring:** Every document in `/members/{uid}` MUST have `uid == request.auth.uid == uid_path`, `role == 'member'` (immutable), and `createdAt == request.time`.
2. **Duplicate Mobile Number Prevention:** Every document in `/phone_index/{phoneId}` MUST satisfy `phoneId == data.phone`, match `^01[0-9]{9}$`, only be created when `!exists(/databases/$(database)/documents/phone_index/$(phoneId))`, and never be deleted by a non-admin member.
3. **Zero Privilege Escalation:** Clients cannot write `role: 'admin'`, cannot write `/admins/{uid}` unless already an admin, and cannot modify `uid`, `phone`, `member_code`, `referral_code`, or `createdAt` after creation.
4. **Master Gate & Subcollection Isolation:** `/members/{uid}/orders/{orderNumber}` can only be accessed if the parent `/members/{uid}` document exists (`get(...)`) and belongs to `request.auth.uid` (or `isAdmin()`).
5. **PII Isolation & Query Enforcer:** No blanket `isSignedIn()` reads on `/members` or `/phone_index`. `list` queries on `/members` MUST validate `resource.data.uid == request.auth.uid || isAdmin()`.
6. **Temporal & Volumetric Integrity:** All `createdAt`/`updatedAt`/`lockedAt` timestamps MUST equal `request.time`, all strings enforce explicit `.size()` caps, and all path IDs enforce regex + length validation (`<= 128`).
7. **Permanent One-Time Admin Registration Lock:** `/admin_registry/lock_v2` can ONLY be created once when `!exists(/admin_registry/lock_v2)` and `!exists(/admin_registry/primary_v2)`, atomically alongside `/admin_registry/primary_v2` and `/admins/{uid}` (`existsAfter` + `getAfter`), and `allow update, delete: if false;` prevents any second Admin registration or unlock forever.
8. **Admin-Only Payment Channels Control:** `/public_config/payment_channels` uses bounded native arrays (`<= 25`) of maps (no JSON strings), allows `get` only to signed-in users (`isSignedIn()`), and restricts `create`/`update` exclusively to `isAdmin()`.
9. **Global Maintenance Mode Sync:** `/public_config/maintenance` allows single-document `get` (`allow get: if true; allow list: if false;`) with zero PII so every device syncs Maintenance Mode OFF/ON in real time before or after login, while restricting `create`/`update` exclusively to `isAdmin()` with strict field caps (`maintenance_message <= 500`) and `updatedAt == request.time`.
10. **Withdraw Atomic Single-Processing & No-Refund on Approval:** `/withdraw_requests/{reqNum}` can only transition from `status == 'pending'` to `'approved'` or `'rejected'`. Once in `'approved'` or `'rejected'`, further updates are rejected (`existing().status == 'pending'`). Approval never adds money back to `wallet_balance`.
11. **Single-Use 4–5 Minute OTPs:** `/otps/{otpId}` verifies hashed OTPs, enforces maximum attempts, requires `existing().used_at == null && existing().revoked_at == null`, and once marked used or expired cannot be consumed again.
12. **Serverless Photo & Chunked Video Storage:** `/support_media/{mediaId}` and `/support_media/{mediaId}/chunks/{chunkIdx}` store compressed images and video chunks safely with size caps without incurring Google Cloud billing or requiring paid Firebase Storage.
13. **Zero-Delete Support Retention & Archive/Hide Controls:** `/support_tickets` and `/support_tickets/{ticketId}/messages/{msgId}` forbid `delete` (`allow delete: if false;`), allowing Admin only to toggle `is_archived`/`is_hidden` flags.
14. **Referral Index Zero-PII & Public Validation:** `/member_referral_index/{code}` allows unauthenticated single-doc `get` for `?ref=CODE` signup preview while strictly prohibiting `phone` PII and restricting `list` to Admin.
15. **Immutable Version Snapshots & Error Telemetry:** `/config_snapshots/{versionId}` and `/error_logs/{logId}` prohibit updates and deletes (`allow update, delete: if false;`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Yield `PERMISSION_DENIED`)
1. **Unauthenticated Member Read:** Signed-out client reads `/members/uid_123` or `/public_config/payment_channels`.
2. **Cross-User PII Read:** Authenticated user `uid_A` reads `/members/uid_B` or `/admin_registry/primary`.
3. **Self-Privilege Escalation:** Authenticated user creates `/members/uid_A` with `role: 'admin'`, or tries second Admin bootstrap after `/admin_registry/lock_v2` exists.
4. **Shadow Ghost Field Injection:** Authenticated user creates `/members/uid_A` or `/admin_registry/lock_v2` with extra field `isVipBypass: true`.
5. **Identity Spoofing:** Authenticated user `uid_A` creates `/members/uid_A` or `/admin_registry/primary_v2` with `uid: 'uid_B'`.
6. **Duplicate Phone Overwrite:** Authenticated user `uid_B` overwrites existing `/phone_index/01711111111` belonging to `uid_A`.
7. **Admin Lock Tampering / Reset:** Any user (even admin) attempts `update` or `delete` on `/admin_registry/lock_v2` or `delete` on `/admin_registry/primary_v2`.
8. **Immutable Field Mutation:** Authenticated user updates `/members/uid_A` changing `member_code` or `phone` or `createdAt`.
9. **Fake Server Timestamp:** Authenticated user creates `/members/uid_A` or `/admin_registry/lock_v2` with client-forged timestamp instead of `request.time`.
10. **Path ID Poisoning:** Authenticated user attempts write to `/members/invalid..slash$id` or >128-char ID.
11. **Unbounded String / Array / Value Poisoning:** Authenticated user updates `name` with >120 chars, negative `wallet_balance`, or `bkash_entries` > 25 items.
12. **Double Withdraw Processing / Tampering:** Authenticated user attempts to re-approve an already approved withdrawal or modify a processed withdrawal status.

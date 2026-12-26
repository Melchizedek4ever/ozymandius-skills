;; nft: a SIP-009 collection with a fixed maximum size.
;; Copyright (C) 2026 Ezra Kewa. MIT licence, see LICENSE-STARTERS.md
;;
;; Trust model
;; - The owner can mint up to MAX_TOKENS and change the metadata link until
;;   they freeze it. Freezing cannot be undone.
;; - The owner cannot move or burn anyone else's NFT.

(impl-trait 'SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.nft-trait.nft-trait)

(define-constant ERR_NOT_OWNER (err u200))
(define-constant ERR_NOT_PENDING_OWNER (err u201))
(define-constant ERR_NOT_SENDER (err u202))
(define-constant ERR_SOLD_OUT (err u203))
(define-constant ERR_METADATA_FROZEN (err u204))

(define-constant MAX_TOKENS u1000)

(define-non-fungible-token example-nft uint)

(define-data-var contract-owner principal tx-sender)
(define-data-var pending-owner (optional principal) none)
(define-data-var last-token-id uint u0)
;; Use {id} where the token number belongs, for example "ipfs://<cid>/{id}.json".
(define-data-var token-uri (optional (string-ascii 256)) none)
(define-data-var metadata-frozen bool false)

;; Asset functions: tx-sender, so other contracts can build on them.

(define-public (transfer
    (token-id uint)
    (sender principal)
    (recipient principal)
  )
  (begin
    (asserts! (is-eq tx-sender sender) ERR_NOT_SENDER)
    ;; nft-transfer? also fails when `sender` does not own the token.
    (try! (nft-transfer? example-nft token-id sender recipient))
    (print {
      event: "transfer",
      token-id: token-id,
      from: sender,
      to: recipient,
    })
    (ok true)
  )
)

;; Admin functions: the owner must call directly.

(define-public (mint (recipient principal))
  (let ((token-id (+ (var-get last-token-id) u1)))
    (try! (assert-owner))
    (asserts! (<= token-id MAX_TOKENS) ERR_SOLD_OUT)
    (try! (nft-mint? example-nft token-id recipient))
    (var-set last-token-id token-id)
    (print {
      event: "mint",
      token-id: token-id,
      to: recipient,
    })
    (ok token-id)
  )
)

(define-public (set-token-uri (uri (optional (string-ascii 256))))
  (begin
    (try! (assert-owner))
    (asserts! (not (var-get metadata-frozen)) ERR_METADATA_FROZEN)
    (var-set token-uri uri)
    ;; SIP-019 metadata update notice, read by indexers.
    (print {
      notification: "token-metadata-update",
      payload: {
        token-class: "nft",
        contract-id: current-contract,
      },
    })
    (ok true)
  )
)

(define-public (freeze-metadata)
  (begin
    (try! (assert-owner))
    (var-set metadata-frozen true)
    (print { event: "freeze-metadata" })
    (ok true)
  )
)

(define-public (propose-owner (new-owner (optional principal)))
  (begin
    (try! (assert-owner))
    (var-set pending-owner new-owner)
    (print {
      event: "propose-owner",
      pending: new-owner,
    })
    (ok true)
  )
)

(define-public (accept-ownership)
  (begin
    (asserts!
      (and
        (is-eq tx-sender contract-caller)
        (is-eq (some tx-sender) (var-get pending-owner))
      )
      ERR_NOT_PENDING_OWNER
    )
    (var-set contract-owner tx-sender)
    (var-set pending-owner none)
    (print {
      event: "accept-ownership",
      owner: tx-sender,
    })
    (ok true)
  )
)

(define-private (assert-owner)
  (ok (asserts!
    (and
      (is-eq tx-sender contract-caller)
      (is-eq tx-sender (var-get contract-owner))
    )
    ERR_NOT_OWNER
  ))
)

(define-read-only (get-last-token-id)
  (ok (var-get last-token-id))
)

;; The same link is returned for every id. Wallets replace {id} themselves.
(define-read-only (get-token-uri (token-id_ uint))
  (ok (var-get token-uri))
)

(define-read-only (get-owner (token-id uint))
  (ok (nft-get-owner? example-nft token-id))
)

(define-read-only (get-contract-owner)
  (var-get contract-owner)
)

;; Fuzz tests (Rendezvous). Clarinet leaves these out of real deployments.

;; #[env(simnet)]
;; #[allow(unnecessary_tuple)]
(define-map context
  (string-ascii 100)
  { called: uint }
)

;; #[env(simnet)]
(define-private (update-context
    (function-name (string-ascii 100))
    (called uint)
  )
  (ok (map-set context function-name { called: called }))
)

;; #[env(simnet)]
(define-read-only (invariant-ids-within-cap)
  (<= (var-get last-token-id) MAX_TOKENS)
)

;; #[env(simnet)]
(define-read-only (invariant-one-id-per-mint)
  (is-eq (var-get last-token-id)
    (default-to u0 (get called (map-get? context "mint")))
  )
)

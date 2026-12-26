;; token: a SIP-010 fungible token with a fixed maximum supply.
;; Copyright (C) 2026 Ezra Kewa. MIT licence, see LICENSE-STARTERS.md
;;
;; Trust model
;; - The owner can mint up to MAX_SUPPLY and change the metadata link.
;; - The owner cannot move, freeze or burn anyone else's tokens.

(impl-trait 'SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE.sip-010-trait-ft-standard.sip-010-trait)

(define-constant ERR_NOT_OWNER (err u100))
(define-constant ERR_NOT_PENDING_OWNER (err u101))
(define-constant ERR_NOT_SENDER (err u102))
(define-constant ERR_ZERO_AMOUNT (err u103))
(define-constant ERR_MAX_SUPPLY (err u104))

(define-constant TOKEN_NAME "Example Token")
(define-constant TOKEN_SYMBOL "EXT")
(define-constant TOKEN_DECIMALS u6)
(define-constant MAX_SUPPLY u1000000000000) ;; 1,000,000 tokens at 6 decimals

(define-fungible-token example-token MAX_SUPPLY)

(define-data-var contract-owner principal tx-sender)
(define-data-var pending-owner (optional principal) none)
(define-data-var token-uri (optional (string-utf8 256)) none)

;; Asset functions: tx-sender, so other contracts can build on them.
;; The user's wallet limits what can move with post-conditions.

(define-public (transfer
    (amount uint)
    (sender principal)
    (recipient principal)
    (memo (optional (buff 34)))
  )
  (begin
    (asserts! (is-eq tx-sender sender) ERR_NOT_SENDER)
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    (try! (ft-transfer? example-token amount sender recipient))
    ;; SIP-010 asks for the bare memo, so this print is not a tuple.
    (match memo
      note (print note)
      0x
    )
    (ok true)
  )
)

(define-public (burn (amount uint))
  (begin
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    (try! (ft-burn? example-token amount tx-sender))
    (print {
      event: "burn",
      amount: amount,
      from: tx-sender,
    })
    (ok true)
  )
)

;; Admin functions: the owner must call directly.

(define-public (mint
    (amount uint)
    (recipient principal)
  )
  (begin
    (try! (assert-owner))
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    ;; Subtract instead of add, so a huge amount cannot overflow.
    (asserts! (<= amount (- MAX_SUPPLY (ft-get-supply example-token)))
      ERR_MAX_SUPPLY
    )
    (try! (ft-mint? example-token amount recipient))
    (print {
      event: "mint",
      amount: amount,
      to: recipient,
    })
    (ok true)
  )
)

(define-public (set-token-uri (uri (optional (string-utf8 256))))
  (begin
    (try! (assert-owner))
    (var-set token-uri uri)
    ;; SIP-019 metadata update notice, read by indexers.
    (print {
      notification: "token-metadata-update",
      payload: {
        token-class: "ft",
        contract-id: current-contract,
      },
    })
    (ok true)
  )
)

;; Ownership moves in two steps, so a mistyped address cannot lock you out.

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

(define-read-only (get-name)
  (ok TOKEN_NAME)
)

(define-read-only (get-symbol)
  (ok TOKEN_SYMBOL)
)

(define-read-only (get-decimals)
  (ok TOKEN_DECIMALS)
)

(define-read-only (get-balance (who principal))
  (ok (ft-get-balance example-token who))
)

(define-read-only (get-total-supply)
  (ok (ft-get-supply example-token))
)

(define-read-only (get-token-uri)
  (ok (var-get token-uri))
)

(define-read-only (get-owner)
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
(define-read-only (invariant-supply-within-cap)
  (<= (ft-get-supply example-token) MAX_SUPPLY)
)

;; #[env(simnet)]
(define-read-only (invariant-no-supply-without-mint)
  (or
    (> (default-to u0 (get called (map-get? context "mint"))) u0)
    (is-eq (ft-get-supply example-token) u0)
  )
)

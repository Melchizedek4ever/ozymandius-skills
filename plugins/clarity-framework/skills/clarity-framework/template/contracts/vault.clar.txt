;; vault: holds STX for many users and gives each one back exactly their own.
;; Copyright (C) 2026 Ezra Kewa. MIT licence, see LICENSE-STARTERS.md
;;
;; Trust model
;; - Only the depositor can take a deposit out, and it always goes to them.
;; - The owner can pause new deposits. The owner cannot pause withdrawals and
;;   cannot touch deposits.

(define-constant ERR_NOT_OWNER (err u300))
(define-constant ERR_NOT_PENDING_OWNER (err u301))
(define-constant ERR_ZERO_AMOUNT (err u302))
(define-constant ERR_INSUFFICIENT_DEPOSIT (err u303))
(define-constant ERR_DEPOSITS_PAUSED (err u304))

(define-data-var contract-owner principal tx-sender)
(define-data-var pending-owner (optional principal) none)
(define-data-var deposits-paused bool false)
(define-data-var total-deposits uint u0)

(define-map deposits
  principal
  uint
)

;; Asset functions: tx-sender, so other contracts can build on them.

(define-public (deposit (amount uint))
  (begin
    (asserts! (not (var-get deposits-paused)) ERR_DEPOSITS_PAUSED)
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    (try! (stx-transfer? amount tx-sender current-contract))
    (map-set deposits tx-sender (+ (get-deposit tx-sender) amount))
    (var-set total-deposits (+ (var-get total-deposits) amount))
    (print {
      event: "deposit",
      who: tx-sender,
      amount: amount,
    })
    (ok true)
  )
)

(define-public (withdraw (amount uint))
  (let (
      ;; Inside as-contract? tx-sender becomes this contract, so keep the
      ;; user's address first.
      (user tx-sender)
      (balance (get-deposit tx-sender))
    )
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    (asserts! (<= amount balance) ERR_INSUFFICIENT_DEPOSIT)
    ;; Record first, pay second.
    (if (is-eq amount balance)
      (map-delete deposits user)
      (map-set deposits user (- balance amount))
    )
    (var-set total-deposits (- (var-get total-deposits) amount))
    ;; The allowance caps what this call can ever send out.
    (try! (as-contract? ((with-stx amount))
      (try! (stx-transfer? amount tx-sender user))
    ))
    (print {
      event: "withdraw",
      who: user,
      amount: amount,
    })
    (ok true)
  )
)

;; Admin functions: the owner must call directly.

(define-public (set-deposits-paused (paused bool))
  (begin
    (try! (assert-owner))
    (var-set deposits-paused paused)
    (print {
      event: "set-deposits-paused",
      paused: paused,
    })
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

(define-read-only (get-deposit (who principal))
  (default-to u0 (map-get? deposits who))
)

(define-read-only (get-total-deposits)
  (var-get total-deposits)
)

(define-read-only (get-deposits-paused)
  (var-get deposits-paused)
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

;; The vault can always pay everyone back.
;; #[env(simnet)]
(define-read-only (invariant-solvent)
  (>= (stx-get-balance current-contract) (var-get total-deposits))
)

;; #[env(simnet)]
(define-read-only (invariant-nothing-held-without-deposit)
  (or
    (> (default-to u0 (get called (map-get? context "deposit"))) u0)
    (is-eq (var-get total-deposits) u0)
  )
)

;; Depositing then withdrawing the same amount changes nothing.
;; #[env(simnet)]
(define-private (test-deposit-then-withdraw (amount uint))
  (let (
      (deposit-before (get-deposit tx-sender))
      (total-before (var-get total-deposits))
    )
    (if (or
        (is-eq amount u0)
        (> amount (stx-get-balance tx-sender))
        (var-get deposits-paused)
      )
      (ok false) ;; discard inputs that do not apply
      (begin
        (try! (deposit amount))
        (try! (withdraw amount))
        (asserts! (is-eq (get-deposit tx-sender) deposit-before) (err u9001))
        (asserts! (is-eq (var-get total-deposits) total-before) (err u9002))
        (ok true)
      )
    )
  )
)

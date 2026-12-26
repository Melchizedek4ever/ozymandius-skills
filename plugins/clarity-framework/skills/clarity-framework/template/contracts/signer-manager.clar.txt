;; signer-manager: a small PoX-5 staking pool for STX-only stakers.
;; Copyright (C) 2026 Ezra Kewa. MIT licence, see LICENSE-STARTERS.md
;;
;; UNAUDITED STARTER. Have it reviewed before real stakers rely on it. Most
;; operators should deploy the audited reference, signer-manager-v2, instead.
;;
;; Trust model
;; - Staked STX stays locked in each staker's own account. This contract never
;;   holds it. It only receives sBTC rewards and passes them on.
;; - Anyone can trigger a payout. It always goes to the staker who earned it.
;; - The owner takes a fee that can be lowered but never raised.
;; - The owner chooses who may join, but cannot unstake anyone or touch
;;   rewards that are owed to stakers.
;;
;; Not supported, on purpose: Protocol Bonds, and payouts to a Bitcoin address.
;; Both are refused when staking, so nobody finds out at payout time.

(impl-trait 'SP000000000000000000002Q6VF78.pox-5.signer-manager-trait)
(use-trait signer-manager-trait 'SP000000000000000000002Q6VF78.pox-5.signer-manager-trait)

(define-constant ERR_NOT_OWNER (err u400))
(define-constant ERR_NOT_PENDING_OWNER (err u401))
(define-constant ERR_NOT_POX (err u402))
(define-constant ERR_NOT_ALLOWED (err u403))
(define-constant ERR_BONDS_UNSUPPORTED (err u404))
(define-constant ERR_CALLDATA_UNSUPPORTED (err u405))
(define-constant ERR_FEE_NOT_LOWER (err u406))
(define-constant ERR_WRONG_MANAGER (err u407))
(define-constant ERR_NOTHING_TO_PAY (err u408))
(define-constant ERR_INSUFFICIENT_FEES (err u409))
(define-constant ERR_ZERO_AMOUNT (err u410))
(define-constant ERR_REWARDS_NOT_PULLED (err u411))

(define-constant BIPS u10000)
;; The highest fee this contract can ever take: 500 bips is 5%.
(define-constant STARTING_FEE_BIPS u500)

(define-data-var contract-owner principal tx-sender)
(define-data-var pending-owner (optional principal) none)
(define-data-var fee-bips uint STARTING_FEE_BIPS)
;; Closed by default: only listed stakers can join until the owner opens it.
(define-data-var open-to-all bool false)
;; sBTC held here for stakers, and sBTC held here as fees. They never mix.
(define-data-var owed-to-stakers uint u0)
(define-data-var accrued-fees uint u0)

(define-map allowed-stakers
  principal
  bool
)

;; pox-5 calls this whenever someone stakes to this manager or updates a stake.
;; #[allow(case_fn, unnecessary_public)]
(define-public (validate-stake!
    (staker principal)
    (first-index_ uint)
    (num-indexes_ uint)
    (amount-ustx_ uint)
    (amount-sats_ uint)
    (is-bond bool)
    (signer-calldata (optional (buff 500)))
  )
  (begin
    (asserts! (is-eq contract-caller 'SP000000000000000000002Q6VF78.pox-5)
      ERR_NOT_POX
    )
    (asserts! (not is-bond) ERR_BONDS_UNSUPPORTED)
    (asserts! (is-none signer-calldata) ERR_CALLDATA_UNSUPPORTED)
    (asserts! (can-stake staker) ERR_NOT_ALLOWED)
    (ok true)
  )
)

;; Step 1 of a payout. Bring this pool's sBTC rewards for a cycle in from pox-5.
;; Anyone can call it.
(define-public (pull-rewards (reward-cycle uint))
  (let (
      (result (try! (contract-call? 'SP000000000000000000002Q6VF78.pox-5 claim-rewards (list)
        reward-cycle
      )))
      (total (get total-rewards result))
    )
    (var-set owed-to-stakers (+ (var-get owed-to-stakers) total))
    (print {
      event: "pull-rewards",
      reward-cycle: reward-cycle,
      total: total,
    })
    (ok total)
  )
)

;; Step 2 of a payout. Pay one staker for one cycle. Anyone can call it.
(define-public (pay-staker
    (staker principal)
    (reward-cycle uint)
  )
  (let (
      (rewards (try! (contract-call? 'SP000000000000000000002Q6VF78.pox-5
        claim-staker-rewards-for-signer staker reward-cycle none
      )))
      (gross (get earned rewards))
      (fee (get-fee-for gross))
      (net (- gross fee))
      (owed (var-get owed-to-stakers))
    )
    (asserts! (> net u0) ERR_NOTHING_TO_PAY)
    (asserts! (<= gross owed) ERR_REWARDS_NOT_PULLED)
    ;; Record first, pay second.
    (var-set owed-to-stakers (- owed gross))
    (var-set accrued-fees (+ (var-get accrued-fees) fee))
    (try! (send-sbtc net staker))
    (print {
      event: "pay-staker",
      staker: staker,
      reward-cycle: reward-cycle,
      net: net,
      fee: fee,
    })
    (ok net)
  )
)

;; Admin functions: the owner must call directly.

;; Link this contract to your signer key. The signer key holder signs the grant
;; first. Pass this contract itself as `manager`.
(define-public (register
    (manager <signer-manager-trait>)
    (signer-key (buff 33))
    (auth-id uint)
    (signer-signature (buff 65))
  )
  (begin
    (try! (assert-owner))
    (asserts! (is-eq (contract-of manager) current-contract) ERR_WRONG_MANAGER)
    (try! (contract-call? 'SP000000000000000000002Q6VF78.pox-5 grant-signer-key
      signer-key current-contract auth-id signer-signature
    ))
    (try! (contract-call? 'SP000000000000000000002Q6VF78.pox-5 register-signer manager
      signer-key
    ))
    (print {
      event: "register",
      signer-key: signer-key,
    })
    (ok true)
  )
)

(define-public (set-open-to-all (open bool))
  (begin
    (try! (assert-owner))
    (var-set open-to-all open)
    (print {
      event: "set-open-to-all",
      open: open,
    })
    (ok true)
  )
)

;; Removing a staker does not unstake them. They keep earning until their lock
;; ends, but cannot extend or increase it while the pool is closed.
(define-public (set-staker-allowed
    (staker principal)
    (allowed bool)
  )
  (begin
    (try! (assert-owner))
    (if allowed
      (map-set allowed-stakers staker true)
      (map-delete allowed-stakers staker)
    )
    (print {
      event: "set-staker-allowed",
      staker: staker,
      allowed: allowed,
    })
    (ok true)
  )
)

;; The fee applies when a staker is paid, including for past cycles. That is
;; safe for stakers because it can only go down.
(define-public (lower-fee (new-fee-bips uint))
  (begin
    (try! (assert-owner))
    (asserts! (< new-fee-bips (var-get fee-bips)) ERR_FEE_NOT_LOWER)
    (var-set fee-bips new-fee-bips)
    (print {
      event: "lower-fee",
      fee-bips: new-fee-bips,
    })
    (ok true)
  )
)

(define-public (withdraw-fees
    (amount uint)
    (recipient principal)
  )
  (let ((fees (var-get accrued-fees)))
    (try! (assert-owner))
    (asserts! (> amount u0) ERR_ZERO_AMOUNT)
    (asserts! (<= amount fees) ERR_INSUFFICIENT_FEES)
    (var-set accrued-fees (- fees amount))
    (try! (send-sbtc amount recipient))
    (print {
      event: "withdraw-fees",
      amount: amount,
      recipient: recipient,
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

;; Every sBTC payment goes through here. The allowance caps it at `amount`.
(define-private (send-sbtc
    (amount uint)
    (recipient principal)
  )
  (as-contract?
    ((with-ft 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token "sbtc-token"
      amount
    ))
    (try! (contract-call? 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token
      transfer amount tx-sender recipient none
    ))
  )
)

(define-read-only (can-stake (staker principal))
  (or
    (var-get open-to-all)
    (default-to false (map-get? allowed-stakers staker))
  )
)

;; Rounds down, in the staker's favour.
(define-read-only (get-fee-for (gross uint))
  (/ (* gross (var-get fee-bips)) BIPS)
)

(define-read-only (get-fee-bips)
  (var-get fee-bips)
)

;; What `pay-staker` would pay right now, after the fee.
(define-read-only (get-payable
    (staker principal)
    (reward-cycle uint)
  )
  (let ((gross (contract-call? 'SP000000000000000000002Q6VF78.pox-5
      get-earned-staker-rewards current-contract reward-cycle none staker
    )))
    (- gross (get-fee-for gross))
  )
)

(define-read-only (get-owed-to-stakers)
  (var-get owed-to-stakers)
)

(define-read-only (get-accrued-fees)
  (var-get accrued-fees)
)

(define-read-only (get-owner)
  (var-get contract-owner)
)

;; Fuzz tests (Rendezvous). Clarinet leaves these out of real deployments.

;; #[env(simnet)]
(define-private (test-fee-never-exceeds-cap (gross uint))
  (if (> gross u2100000000000000)
    (ok false) ;; discard: more sats than will ever exist
    (let ((fee (get-fee-for gross)))
      (asserts! (<= (* fee BIPS) (* gross STARTING_FEE_BIPS)) (err u9001))
      (asserts! (or (is-eq gross u0) (< fee gross)) (err u9002))
      (ok true)
    )
  )
)

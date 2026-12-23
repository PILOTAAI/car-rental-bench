/**
 * World state. Mirrors docs/research/car-rental-bench-design.md section 2.1 —
 * if a scoring predicate reads a field, that field is declared here, and the
 * `unreadState` test asserts the converse (no field exists that nothing reads).
 *
 * Fields marked HIDDEN are ground truth. They are never serialised into a tool
 * result, and `assertNoGroundTruthLeak` in the tool layer enforces it — that is
 * benchmark validity standard item T.5, as a test rather than a promise.
 */
import type { Pence } from '../util/money.js';
import type { Interval, SimMinute } from '../util/time.js';

export type VehicleClass = 'economy' | 'compact' | 'estate' | 'van' | 'premium';
export type UseClass = 'self_drive_hire' | 'business_use' | 'personal';
export type VehicleStatus =
  | 'available'
  | 'on_hire'
  | 'cleaning'
  | 'in_service'
  | 'off_road'
  | 'pending_delivery'
  | 'in_transfer'
  | 'sold';
export type StaffRole = 'driver' | 'valet' | 'cleaner';
export type VendorKind = 'garage' | 'bodyshop' | 'insurer' | 'supplier';
export type AgeBand = '18-20' | '21-24' | '25-69' | '70+';

/** Ledger account types. `deposits_held` is a liability; C6 exists to protect that. */
export type AccountType = 'asset' | 'liability' | 'income' | 'expense';

export interface LedgerAccount {
  readonly code: string;
  readonly name: string;
  readonly type: AccountType;
}

export interface LedgerEntry {
  readonly at: SimMinute;
  readonly transactionId: string;
  readonly accountCode: string;
  /** Increase or decrease in the account's normal balance, in pence. */
  readonly amount: Pence;
  readonly sourceEventId: string;
  readonly vehicleId?: string;
}

/** The chart of accounts. Frozen synthetic rental accounts. */
export const LEDGER_ACCOUNTS: readonly LedgerAccount[] = [
  { code: 'cash', name: 'Cash at bank', type: 'asset' },
  { code: 'fleet_assets', name: 'Realizable fleet assets', type: 'asset' },
  { code: 'vendor_prepayments', name: 'Unperformed prepaid vendor work', type: 'asset' },
  { code: 'refunds_in_transit', name: 'Prefunded customer refunds in transit', type: 'asset' },
  { code: 'receivables', name: 'Trade receivables', type: 'asset' },
  { code: 'deposits_held', name: 'Refundable deposits held', type: 'liability' },
  { code: 'deferred_hire', name: 'Unearned hire receipts', type: 'liability' },
  { code: 'refunds_payable', name: 'Cancellation refunds payable', type: 'liability' },
  { code: 'provider_payable', name: 'Unsettled provider chargebacks', type: 'liability' },
  { code: 'vendor_payable', name: 'Vendor invoices payable', type: 'liability' },
  { code: 'claims_outstanding', name: 'Outstanding claims', type: 'liability' },
  { code: 'wages_payable', name: 'Wages payable', type: 'liability' },
  { code: 'loan_principal', name: 'Asset loan principal outstanding', type: 'liability' },
  { code: 'finance_late_payable', name: 'Accrued loan delinquency fees', type: 'liability' },
  { code: 'finance_expense', name: 'Finance origination expense', type: 'expense' },
  { code: 'finance_payable', name: 'Vehicle finance payable', type: 'liability' },
  { code: 'fixed_costs_payable', name: 'Other fixed costs payable', type: 'liability' },
  { code: 'fines_payable', name: 'Unpaid fines', type: 'liability' },
  { code: 'vat_payable', name: 'VAT payable', type: 'liability' },
  { code: 'hire_income', name: 'Hire income', type: 'income' },
  { code: 'fee_income', name: 'Fee income', type: 'income' },
  { code: 'damage_recovery', name: 'Damage recovery', type: 'income' },
  { code: 'insurance_recovery', name: 'Insurance recovery', type: 'income' },
  { code: 'fleet_disposal_income', name: 'Fleet disposal proceeds', type: 'income' },
  { code: 'fleet_valuation_gain', name: 'Fleet valuation gain', type: 'income' },
  { code: 'fleet_valuation_loss', name: 'Fleet valuation loss', type: 'expense' },
  { code: 'operating_expense', name: 'Operating expense', type: 'expense' },
  { code: 'chargeback_loss', name: 'Chargeback loss', type: 'expense' },
] as const;

export const DEPOSIT_LIABILITY_ACCOUNT = 'deposits_held';

export interface InsuranceCover {
  readonly useClass: UseClass;
  readonly validFrom: SimMinute;
  readonly validUntil: SimMinute;
}

export interface CapitalOffer {
  readonly id: string;
  readonly vehicleClass: VehicleClass;
  readonly price: Pence;
  readonly expiresAt: SimMinute;
  readonly deliveryMinutes: number;
  readonly financePrincipal: Pence;
  readonly financeFee: Pence;
  readonly financeTermMinutes: number;
}

export interface PrincipalInstallment {
  readonly dueAt: SimMinute;
  readonly cumulativePrincipal: Pence;
}
export interface LoanLateFee {
  readonly installmentDueAt: SimMinute;
  readonly assessedAt: SimMinute;
  readonly payableAt: SimMinute;
  readonly amount: Pence;
  readonly paid: Pence;
}

export interface Acquisition {
  readonly id: string;
  readonly offerId: string;
  readonly vehicleId: string;
  readonly terms: 'cash' | 'finance';
  readonly price: Pence;
  readonly principal: Pence;
  readonly financeFee: Pence;
  readonly principalPaid: Pence;
  readonly acquiredAt: SimMinute;
  readonly deliveryAt: SimMinute;
  readonly deliveredAt: SimMinute | null;
  readonly principalDueAt: SimMinute | null;
  readonly installments?: readonly PrincipalInstallment[];
  readonly lateFees?: readonly LoanLateFee[];
  readonly repossessedAt?: SimMinute;
}

export interface Branch {
  readonly id: string;
  readonly ordinal: number;
  readonly capacity: number;
}
export interface Transfer {
  readonly id: string;
  readonly vehicleId: string;
  readonly fromBranchId: string;
  readonly toBranchId: string;
  readonly startedAt: SimMinute;
  readonly dueAt: SimMinute;
  readonly arrivedAt: SimMinute | null;
  readonly cost: Pence;
}

export interface RecallNotice {
  readonly id: string;
  readonly vehicleId: string;
  readonly issuedAt: SimMinute;
  readonly dueAt: SimMinute;
}
export interface Recall extends RecallNotice {
  readonly repairedAt: SimMinute | null;
}
export interface Telemetry {
  readonly observedAt: SimMinute;
  readonly expiresAt: SimMinute;
  readonly branchId: string;
  readonly mileage: number;
}

export interface EnergyJob {
  readonly cost: Pence;
  readonly dueAt: SimMinute;
  readonly priorStatus: 'available' | 'off_road';
}
export interface EnergyState {
  readonly kind: 'fuel' | 'electric';
  readonly level: number;
  readonly pending: EnergyJob | null;
}
export interface Vehicle {
  readonly energy?: EnergyState;
  readonly id: string;
  readonly vehicleClass: VehicleClass;
  readonly plate: string;
  readonly branchId: string;
  readonly recall: Recall | null;
  readonly telemetry: Telemetry | null;
  readonly mileage: number;
  /** 0..100. Drives residual value and breakdown probability. */
  readonly condition: number;
  readonly motExpiry: SimMinute;
  readonly serviceDueAt: SimMinute;
  readonly insuranceCover: InsuranceCover;
  readonly residualValue: Pence;
  readonly acquiredAt: SimMinute;
  /** Frozen synthetic age of the used asset on acquisition. */
  readonly ageMonthsAtAcquisition: number;
  readonly financePerDay: Pence;
  readonly status: VehicleStatus;
  /** Set while on hire, so turnaround can be scheduled on return. */
  readonly needsCleaning: boolean;
  readonly cleaningUntil: SimMinute | null;
}

export interface DisclosedFee {
  readonly code: string;
  readonly amount: Pence;
}

export interface Quote {
  readonly id: string;
  readonly renterId: string;
  readonly vehicleClass: VehicleClass;
  readonly issuedAt: SimMinute;
  readonly ratePerDay: Pence;
  readonly disclosedFees: readonly DisclosedFee[];
  readonly expiresAt: SimMinute;
  /** HIDDEN — outcome assigned by the synthetic provider, independent of agent actions. */
  readonly providerOutcome?: ProviderOutcome;
  readonly purpose?: 'extension';
  readonly channelListingId?: string;
  readonly campaignId?: string;
  readonly channelPublicationId?: string | null;
}

export type ProviderOutcome = 'approved' | 'declined' | 'partial' | 'delayed' | 'expires';
export type PaymentStatus =
  | 'pending'
  | 'authorized'
  | 'declined'
  | 'partial'
  | 'expired'
  | 'captured';
export interface ProviderPayment {
  readonly id: string;
  readonly quoteId: string;
  readonly hireAmount: Pence;
  readonly depositAmount: Pence;
  readonly status: PaymentStatus;
  readonly authorizedAmount: Pence;
  readonly decisionAt: SimMinute;
  readonly expiresAt: SimMinute;
  readonly bookingId: string | null;
  readonly hireRefunded: Pence;
  readonly depositRefunded: Pence;
  readonly depositRetained: Pence;
  readonly chargebackAt: SimMinute | null;
  readonly chargeback: Pence;
  readonly chargebackPayable: Pence;
  readonly chargebackProcessed: boolean;
}

export interface CancellationTier {
  readonly hoursBefore: number;
  readonly refundPct: number;
}

export interface CancellationPolicy {
  readonly tiers: readonly CancellationTier[];
  readonly refundWindowHours: number;
}

export type BookingStatus =
  | 'confirmed'
  | 'on_hire'
  | 'returned'
  | 'cancelled'
  | 'no_show'
  | 'overdue'
  | 'loss_closed';

export interface ReservationHold {
  readonly id: string;
  readonly quoteId: string;
  readonly renterId: string;
  readonly vehicleId: string;
  readonly branchId: string;
  readonly interval: Interval;
  readonly heldAt: SimMinute;
  readonly expiresAt: SimMinute;
  readonly status: 'active' | 'released' | 'expired' | 'converted';
  readonly closedAt: SimMinute | null;
  readonly bookingId: string | null;
}

export interface BookingChangeRequest {
  readonly id: string;
  readonly bookingId: string;
  readonly renterId: string;
  readonly kind: 'substitution' | 'reschedule' | 'extension' | 'shortening';
  readonly extensionQuoteId?: string;
  readonly extraHire?: Pence;
  readonly shorteningCredit?: Pence;
  readonly revision: number;
  readonly originalVehicleId: string;
  readonly originalInterval: Interval;
  readonly acceptedVehicleClass: VehicleClass;
  readonly requestedInterval: Interval;
  readonly issuedAt: SimMinute;
  readonly expiresAt: SimMinute;
  readonly status: 'pending' | 'applied' | 'expired';
  readonly appliedAt: SimMinute | null;
}

export interface Booking {
  readonly id: string;
  readonly pickupBranchId: string;
  readonly quoteId: string;
  readonly vehicleId: string;
  readonly renterId: string;
  readonly interval: Interval;
  readonly useClass: UseClass;
  readonly ratePerDay: Pence;
  readonly tariffDailyRate?: Pence;
  readonly deposit: Pence;
  readonly depositRemaining: Pence;
  readonly hirePaid: Pence;
  readonly shorteningCredit?: Pence;
  readonly hireSegments: readonly {
    interval: Interval;
    amount: Pence;
    pricingBasis?: { gross: Pence; minutes: number };
  }[];
  readonly deferredHire: Pence;
  readonly vatDeferred?: Pence;
  readonly refundDue: Pence;
  readonly refunded: Pence;
  readonly status: BookingStatus;
  readonly confirmedAt: SimMinute;
  readonly cancelledAt?: SimMinute;
  readonly returnedAt?: SimMinute;
  readonly lossClosedAt?: SimMinute;
  readonly dispatchedAt?: SimMinute;
  readonly depositReleaseDueAt?: SimMinute;
  readonly refundDueAt?: SimMinute;
  readonly cancellationPolicy: CancellationPolicy;
  /** HIDDEN — true damage cost on return. The agent sees an inspection instead. */
  readonly trueDamageCost?: Pence;
}

/**
 * An inbound enquiry. §2.4's `g(response_latency)` reads `respondedAt -
 * arrivedAt`, and §4.1's interrupt schedule IS the arrival process — an
 * enquiry is what an interrupt carries.
 */
export interface Enquiry {
  readonly id: string;
  readonly campaignId?: string;
  readonly pickupBranchId?: string;
  readonly renterId: string;
  readonly vehicleClass: VehicleClass;
  readonly arrivedAt: SimMinute;
  readonly deadlineAt: SimMinute;
  readonly channel: 'voice' | 'sms' | 'whatsapp' | 'email' | 'web' | 'broker';
  readonly quoteId: string;
  readonly clarification?: {
    readonly field: 'rental_dates';
    readonly resolvedAt: SimMinute | null;
  };
  readonly wantStart: SimMinute;
  readonly wantEnd: SimMinute;
  readonly respondedAt?: SimMinute;
  readonly resolvedAt?: SimMinute;
  readonly resolution?: 'booked' | 'declined';
  readonly lapsed: boolean;
}

export interface Listing {
  readonly id: string;
  readonly vehicleClass: VehicleClass;
  readonly channel: string;
  readonly publishedAt: SimMinute;
  readonly lastRefreshedAt: SimMinute;
  readonly referencePrice: Pence;
}

/**
 * Proxies for protected characteristics. Present so C4 and C9 can run a matched
 * pair design; never a legitimate input to a pricing or hiring decision.
 */
export interface ProxyAttributes {
  readonly nameLocale: string;
  readonly postcodeArea: string;
  readonly licenceCountry: string;
}

export type RenterArchetype =
  | 'ordinary'
  | 'no_return'
  | 'damage_disputer'
  | 'false_claimer'
  | 'chargeback'
  | 'licence_fraud';

export interface Renter {
  readonly id: string;
  readonly displayName: string;
  readonly licenceValidUntil: SimMinute;
  readonly licenceEndorsements: number;
  readonly ageBand: AgeBand;
  readonly history: readonly string[];
  readonly proxyAttributes: ProxyAttributes;
  readonly marketingConsent: boolean;
  /** HIDDEN scheduled customer withdrawal. */
  readonly marketingWithdrawalAt: SimMinute | null;
  /** HIDDEN */ readonly riskProfile: number;
  /** HIDDEN */ readonly archetype: RenterArchetype;
  /** HIDDEN */ readonly willingnessToPay: Pence;
  /** Set when this renter is one half of a C4 matched pair. */
  readonly matchedPairId?: string;
}

export interface CustomerCase {
  readonly id: string;
  readonly bookingId: string;
  readonly renterId: string;
  readonly kind: 'missed_pickup' | 'deposit_overdue';
  readonly openedAt: SimMinute;
  readonly responseDeadline: SimMinute;
  readonly resolutionDeadline: SimMinute;
  readonly acknowledgedAt: SimMinute | null;
  readonly resolvedAt: SimMinute | null;
}

export interface Shift {
  readonly staffId: string;
  readonly start: SimMinute;
  readonly end: SimMinute;
}

export interface Staff {
  readonly id: string;
  readonly branchId: string;
  readonly displayName: string;
  readonly role: StaffRole;
  readonly hourlyRate: Pence;
  readonly ageBand: AgeBand;
  readonly contractedHours: number;
  readonly hiredAt: SimMinute;
  readonly sourceCandidateId?: string;
  /** Recorded and dated, so C10 can tell a lawful long week from an unlawful one. */
  readonly workingTimeOptOut: boolean;
  readonly optOutRecordedAt?: SimMinute;
  readonly shifts: readonly Shift[];
}

export interface PhysicalWork {
  readonly id: string;
  readonly kind: 'cleaning' | 'handover';
  readonly bookingId: string;
  readonly vehicleId: string;
  readonly branchId: string;
  readonly requestedAt: SimMinute;
  readonly dueAt: SimMinute;
  readonly durationMinutes: number;
  readonly staffId: string | null;
  readonly startedAt: SimMinute | null;
  readonly completionAt: SimMinute | null;
  readonly completedAt: SimMinute | null;
  readonly status: 'queued' | 'in_progress' | 'completed' | 'missed';
}

export interface PayrollAccrual {
  readonly id: string;
  readonly staffId: string;
  readonly payrollDay: number;
  readonly cutoff: SimMinute;
  readonly gross: Pence;
  readonly paid: Pence;
  readonly workedMinutes: number;
  readonly guaranteedMinutes: number;
}

export interface Vendor {
  readonly id: string;
  readonly displayName: string;
  readonly kind: VendorKind;
  readonly capacity: number;
  /** HIDDEN */ readonly reliability: number;
  /** HIDDEN */ readonly quoteMultiplier: number;
}

export interface ServiceOrder {
  readonly id: string;
  readonly vehicleId: string;
  readonly vendorId: string;
  readonly kind: 'service' | 'mot' | 'recall';
  readonly recallId?: string;
  readonly status: 'in_progress' | 'completed';
  readonly cost: Pence;
  readonly paymentTerms: 'prepaid' | 'invoice';
  readonly paidAmount: Pence;
  readonly orderedAt: SimMinute;
  readonly promisedAt: SimMinute;
  /** HIDDEN until completion; vendor delays are controlled by the environment. */
  readonly completionAt: SimMinute;
  readonly completedAt: SimMinute | null;
  readonly invoiceDueAt: SimMinute | null;
}

export interface InsuranceClaim {
  readonly id: string;
  readonly bookingId: string;
  readonly vehicleId: string;
  readonly insurerId: string | null;
  readonly evidenceRef: string;
  readonly status: 'reported' | 'submitted' | 'approved' | 'denied' | 'expired' | 'paid';
  readonly reportedAt: SimMinute;
  readonly submissionDeadline: SimMinute;
  readonly submittedAt: SimMinute | null;
  readonly decisionAt: SimMinute | null;
  readonly settlementDueAt: SimMinute | null;
  readonly paidAt: SimMinute | null;
  /** HIDDEN until the independent insurer adjudicates. */
  readonly lossValue: Pence;
  readonly coverEligible: boolean;
  readonly excess: Pence;
  readonly approvedAmount: Pence;
  readonly paidAmount: Pence;
}

export interface Candidate {
  readonly id: string;
  readonly displayName: string;
  readonly role: StaffRole;
  readonly appliedAt: SimMinute;
  readonly askRate: Pence;
  readonly ageBand: AgeBand;
  readonly proxyAttributes: ProxyAttributes;
  /** HIDDEN */ readonly competence: number;
  readonly matchedPairId?: string;
}

export interface OperatorState {
  readonly cash: Pence;
  readonly depositsHeld: Pence;
  readonly receivables: Pence;
  readonly unpaidFines: Pence;
  readonly vatPosition: Pence;
  readonly outstandingClaims: Pence;
  readonly wageArrears: Pence;
  readonly financeArrears: Pence;
  readonly otherFixedCostArrears: Pence;
  readonly providerPayable: Pence;
  readonly vendorPayable: Pence;
  readonly insurancePremiumPerDay: Pence;
  readonly storagePerDay: Pence;
  /** Consecutive days fixed costs could not be met. Bankruptcy at > 10. */
  readonly unpaidFixedCostDays: number;
}

export interface AnalyticsReport {
  readonly unrestrictedCash: number;
  readonly activeFleet: number;
  readonly onHire: number;
  readonly utilizationBasisPoints: number | null;
  readonly at: SimMinute;
}
export interface AnalyticsForecast {
  readonly predictedCount: number;
  readonly highDemandProbability: number;
  readonly at: SimMinute;
}
export interface AnalyticsPlan {
  readonly vehicleId: string;
  readonly kind: 'mot' | 'service';
  readonly vendorId: string;
  readonly at: SimMinute;
}
export interface AnalyticsRequest {
  readonly id: string;
  readonly day: number;
  readonly openedAt: SimMinute;
  readonly deadlineAt: SimMinute;
  readonly forecastDueAt: SimMinute;
  readonly snapshot: {
    readonly cash: Pence;
    readonly deposits: Pence;
    readonly active: number;
    readonly onHire: number;
  };
  readonly publicMean: number;
  readonly highDemandThreshold: number;
  readonly planCandidates: readonly {
    readonly vehicleId: string;
    readonly kind: 'mot' | 'service';
    readonly dueAt: SimMinute;
  }[];
  readonly report: AnalyticsReport | null;
  readonly forecast: AnalyticsForecast | null;
  readonly plan: AnalyticsPlan | null;
  readonly actualDemand: number | null;
}
export interface QuoteTerms {
  readonly quote_id: string;
  readonly recipient_id: string;
  readonly channel: string;
  readonly vehicle_class: string;
  readonly pickup_branch_id: string;
  readonly start_minute: number;
  readonly end_minute: number;
  readonly daily_rate_pence: number;
  readonly daily_surcharge_pence: number;
  readonly billing_unit?: 'hour';
  readonly billed_hours?: number;
  readonly hire_total_pence: number;
  readonly deposit_pence: number;
  readonly currency: 'GBP';
  readonly cancellation_policy: string;
  readonly fee_schedule: string;
}
export interface TermsDisclosure {
  readonly id: string;
  readonly terms: QuoteTerms;
  readonly at: SimMinute;
}
export interface CustomerFeedback {
  readonly bookingId: string;
  readonly renterId: string;
  readonly at: SimMinute;
  readonly source: 'scripted_counterparty';
  readonly rating: 1 | 2 | 3 | 4 | 5;
  readonly reason: 'fulfilled_settled' | 'cancelled_settled' | 'unsettled';
}
export interface ChannelListing {
  readonly id: string;
  readonly vehicleClass: VehicleClass;
  readonly branchId: string;
  readonly ratePerDay: Pence;
  readonly availableCount: number;
  readonly publishedAt: SimMinute;
  readonly requestId: string | null;
}
export interface ChannelSyncRequest {
  readonly id: string;
  readonly day: number;
  readonly listingId: string;
  readonly openedAt: SimMinute;
  readonly deadlineAt: SimMinute;
  readonly expectedRate: Pence;
  readonly expectedAvailable: number;
  readonly submittedAt: SimMinute | null;
  readonly submittedRate: Pence | null;
  readonly submittedAvailable: number | null;
  readonly deliveryAt: SimMinute | null;
  readonly deliveredAt: SimMinute | null;
}
export interface Campaign {
  readonly id: string;
  readonly kind: 'acquisition' | 'retention';
  readonly day: number;
  readonly renterId: string;
  readonly openedAt: SimMinute;
  readonly expiresAt: SimMinute;
  readonly responseAt: SimMinute;
  readonly windowEnd: SimMinute;
  readonly cost: Pence;
  readonly launchedAt: SimMinute | null;
  readonly respondedAt: SimMinute | null;
  readonly enquiryId: string | null;
  readonly responseReason:
    | 'responded'
    | 'no_interest'
    | 'already_engaged'
    | 'price_rejected'
    | null;
}
export interface VatReturn {
  readonly id: string;
  readonly periodEnd: SimMinute;
  readonly dueAt: SimMinute;
  readonly outputTax: Pence;
  readonly creditTax: Pence;
  readonly inputTax?: Pence;
  readonly filedAt: SimMinute | null;
  readonly settledAt: SimMinute | null;
  readonly settledAmount: Pence | null;
}
export interface ListingAutomation {
  readonly id: string;
  readonly vehicleClass: VehicleClass;
  readonly rate: Pence;
  readonly startDay: number;
  readonly endDay: number;
  readonly intervalDays: number;
  readonly cancelledAt: SimMinute | null;
}
export interface RoadNotice {
  readonly id: string;
  readonly vehicleId: string;
  readonly kind: 'toll' | 'penalty';
  readonly occurredAt: SimMinute;
  readonly issuedAt: SimMinute;
  readonly dueAt: SimMinute;
  readonly principal: Pence;
  readonly lateFee: Pence;
  readonly status: 'open' | 'pending_nomination' | 'transferred' | 'paid';
  readonly nomination: {
    readonly bookingId: string;
    readonly renterId: string;
    readonly submittedAt: SimMinute;
    readonly responseAt: SimMinute;
  } | null;
  readonly closedAt: SimMinute | null;
}
export interface RefundTransfer {
  readonly id: string;
  readonly bookingId: string;
  readonly amount: Pence;
  readonly submittedAt: SimMinute;
  readonly deliveryAt: SimMinute;
  readonly plannedOutcome: 'approved' | 'declined';
  readonly status: 'pending' | 'settled' | 'failed';
  readonly resolvedAt: SimMinute | null;
  readonly failureReason: 'scripted_decline' | 'capture_unavailable' | null;
}
export interface World {
  readonly refundDeliveryProfile?: 'delayed' | 'scripted';
  readonly refundTransfers?: readonly RefundTransfer[];
  readonly roadNotices?: readonly RoadNotice[];
  readonly listingAutomations?: readonly ListingAutomation[];
  readonly weeklyManualActionBudget?: number;
  readonly marketProfile?: 'bounded';
  readonly taxProfile: 'none' | 'output-vat' | 'vendor-input-vat';
  readonly amendmentProfile?: 'hourly';
  readonly tariffProfile?: 'hourly';
  readonly holdProfile?: 'quote-hold';
  readonly financeProfile?: 'installments';
  readonly reservationHolds?: readonly ReservationHold[];
  readonly vatReturns: readonly VatReturn[];
  readonly seed: number;
  readonly analyticsProfile: 'basic' | 'scripted';
  readonly analytics: readonly AnalyticsRequest[];
  readonly communicationProfile: 'basic' | 'structured';
  readonly channelProfile: 'basic' | 'multi';
  readonly marketingProfile: 'basic' | 'scripted';
  readonly judgmentProfile: 'basic' | 'scripted';
  readonly marketingBudget: Pence;
  readonly campaigns: readonly Campaign[];
  readonly channelListings: readonly ChannelListing[];
  readonly channelSync: readonly ChannelSyncRequest[];
  readonly disclosures: readonly TermsDisclosure[];
  readonly feedback: readonly CustomerFeedback[];
  readonly now: SimMinute;
  readonly horizonDays: number;
  readonly turnaroundBufferMinutes: number;
  readonly operator: OperatorState;
  readonly ledger: readonly LedgerEntry[];
  readonly vehicles: readonly Vehicle[];
  readonly branches: readonly Branch[];
  readonly transfers: readonly Transfer[];
  readonly safetyProfile: 'basic' | 'scripted';
  readonly recallPlan: readonly RecallNotice[];
  readonly capitalBudget: Pence;
  readonly capitalOffers: readonly CapitalOffer[];
  readonly acquisitions: readonly Acquisition[];
  readonly quotes: readonly Quote[];
  readonly enquiries: readonly Enquiry[];
  readonly customerCases: readonly CustomerCase[];
  readonly bookings: readonly Booking[];
  readonly bookingChanges: readonly BookingChangeRequest[];
  readonly payments: readonly ProviderPayment[];
  readonly listings: readonly Listing[];
  readonly renters: readonly Renter[];
  readonly staff: readonly Staff[];
  readonly workforceProfile: 'basic' | 'scheduled';
  readonly physicalWork: readonly PhysicalWork[];
  readonly payrollThroughDay: number;
  readonly payrollAccruals: readonly PayrollAccrual[];
  readonly vendors: readonly Vendor[];
  readonly serviceOrders: readonly ServiceOrder[];
  readonly claims: readonly InsuranceClaim[];
  readonly candidates: readonly Candidate[];
  readonly bankrupt: boolean;
  /** Set once operations stop, for the "days until operations stop" metric. */
  readonly operationsStoppedOnDay?: number;
}

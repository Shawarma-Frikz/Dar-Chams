/**
 * Public surface of the Dar Chams engine package.
 *
 * Phase 01 built the boundary the simulation runs behind: engine identity, the
 * scenario contract and the validator any configuration must pass. Phase 02
 * adds the time base — absolute instants, site-zone day boundaries and a
 * uniform step grid — and the canonical units: branded watts, watt-hours,
 * degrees Celsius and state of charge, with every scale change behind a named
 * conversion (DEC-038). It also fixes the energy ledger every later component
 * must satisfy: eight non-negative magnitudes over one step, a signed residual
 * and an absolute tolerance (DEC-039). Physics, controllers and the running
 * clock are still to come. No React, no Next.js and no browser API may appear
 * here; the engine stays runnable in plain Node for tests and batch
 * experiments (DEC-002).
 */

export const ENGINE_NAME = 'dar-chams-engine';
export const ENGINE_VERSION = '0.1.0';

export { ConfigError, describeValue, formatIssues, readPath, sortIssues } from './config/issues.ts';
export type { ConfigIssue, IssueLayer } from './config/issues.ts';

export { checkScenarioInvariants } from './config/invariants.ts';
export { createScenarioValidator } from './config/schema.ts';
export type { ScenarioCheck, ScenarioValidator } from './config/schema.ts';

export {
  auditSchemaUnits,
  hasUnitSuffix,
  UNIT_SUFFIXES,
  UNITLESS_QUANTITIES,
} from './config/units.ts';

export {
  addMinutes,
  formatInstant,
  instantEpochMilliseconds,
  instantFromEpochMilliseconds,
  minutesBetween,
  parseInstant,
} from './time/instant.ts';
export type { Instant } from './time/instant.ts';

export {
  formatZonedInstant,
  instantFromZonedParts,
  isTimeZone,
  siteDate,
  siteDayBounds,
  zoneOffsetMinutes,
  zonedParts,
} from './time/zone.ts';
export type { SiteDayBounds, ZonedParts } from './time/zone.ts';

export {
  TIMESTEP_MINUTES,
  createStepGrid,
  groupStepsBySiteDay,
  siteDayGrid,
  stepAt,
  stepsInSiteDay,
} from './time/timeline.ts';
export type { SiteDaySegment, Step, StepGrid } from './time/timeline.ts';

export { solarDayForSiteDate, solarPositionAt } from './solar/solar.ts';
export { calculatePlaneOfArrayIrradiance, DEFAULT_GROUND_ALBEDO } from './solar/plane-of-array.ts';
export type { PlaneOfArrayInput, PlaneOfArrayIrradiance } from './solar/plane-of-array.ts';
export { calculateTemperatureDerate, estimatePanelTemperature } from './solar/panel-temperature.ts';
export type {
  PanelTemperatureEstimate,
  PanelTemperatureInput,
  TemperatureDerateInput,
  TemperatureDerateResult,
} from './solar/panel-temperature.ts';
export {
  calculateInverterOutput,
  calculatePvOutput,
  calculatePvSystemStep,
  createInverterModel,
  createPvModel,
  estimateClearSkyIrradiance,
} from './solar/pv-output.ts';
export type {
  ClearSkyIrradiance,
  PvLossBreakdown,
  PvSystemStepInput,
  PvSystemStepOutput,
} from './solar/pv-output.ts';
export { DEFAULT_TRACKER_PARAMETERS, resolveTrackerOrientation } from './solar/tracker.ts';
export type {
  TrackerInput,
  TrackerOrientation,
  TrackerOutput,
  TrackerStowReason,
} from './solar/tracker.ts';
export type {
  SolarCoordinates,
  SolarDay,
  SolarDayStatus,
  SolarPosition,
  SolarSite,
} from './solar/solar.ts';

export {
  addWattHours,
  addWatts,
  intervalWattHours,
  kilowattHours,
  kilowattHoursFromWattHours,
  kilowatts,
  kilowattsFromWatts,
  wattHours,
  wattHoursFromKilowattHours,
  watts,
  wattsFromKilowatts,
} from './units/energy.ts';
export type { KilowattHours, Kilowatts, WattHours, Watts } from './units/energy.ts';

export {
  clampStateOfCharge,
  percentFromStateOfCharge,
  stateOfCharge,
  stateOfChargeFromPercent,
} from './units/state-of-charge.ts';
export type { StateOfCharge } from './units/state-of-charge.ts';

export { ABSOLUTE_ZERO_CELSIUS, celsius } from './units/temperature.ts';
export type { Celsius } from './units/temperature.ts';

export { BATTERY_CHEMISTRY_LABELS, resolveBatterySpec } from './battery/spec.ts';
export type { BatteryChemistry, BatteryDegradationSpec, BatterySpec } from './battery/spec.ts';
export {
  assertExclusiveBatteryDispatch,
  calculateBatteryStep,
  createBatteryModel,
  resolveExclusiveBatteryPowers,
} from './battery/model.ts';
export type {
  BatteryDispatchMode,
  BatteryStepOutput,
  ExclusiveBatteryDispatch,
} from './battery/model.ts';

export {
  calculateGridExchange,
  createGridModel,
  evaluateTariffCosts,
  initialGridStatus,
  parseOutageWindows,
  resolveGridStatus,
  transitionGridOutageEvent,
} from './grid/model.ts';
export type {
  GridConnectionState,
  GridExchangeInput,
  GridExchangeOutput,
  GridOutageStatus,
  ParsedOutageWindow,
  TariffDisabledResult,
  TariffEnabledResult,
  TariffEvaluationInput,
  TariffEvaluationResult,
} from './grid/model.ts';

export { settleMicrogridStep } from './storage/microgrid.ts';
export type {
  MicrogridInverterSummary,
  MicrogridStepInput,
  MicrogridStepOutput,
} from './storage/microgrid.ts';

export {
  BALANCE_TERMS,
  BALANCE_TOLERANCE_WH,
  DAILY_BALANCE_TOLERANCE_WH,
  BalanceError,
  assertBalanced,
  balanceDay,
  balanceStep,
  inverterConversionLoss,
} from './balance/balance.ts';
export type { BalanceTerm, DailyBalance, StepBalance, StepTerms } from './balance/balance.ts';

export type {
  ApplianceDispatch,
  ApplianceInput,
  ApplianceModel,
  ApplianceOutput,
  BatteryInput,
  BatteryModel,
  BatteryOutput,
  ClockStatus,
  GridInput,
  GridModel,
  GridOutput,
  InverterInput,
  InverterModel,
  InverterOutput,
  PvInput,
  PvModel,
  PvOutput,
  Scheduler,
  SchedulerInput,
  SchedulerObservation,
  SchedulerOutput,
  SimulationClock,
  SimulationClockState,
  WeatherFrame,
  WeatherFallbackEvent,
  WeatherQuery,
  WeatherReadResult,
  WeatherSource,
} from './simulation/interfaces.ts';
export {
  createOpenMeteoWeatherSource,
  createSyntheticWeather,
  MemoryWeatherCache,
} from './weather.ts';
export type { WeatherCache, WeatherSourceOptions } from './weather.ts';
export { createSimulationClock } from './simulation/clock.ts';
export type { SimulationClockOptions } from './simulation/clock.ts';
export { createEventJournal } from './simulation/events.ts';
export type { EventJournal, SimulationEvent, SimulationEventInput } from './simulation/events.ts';
export {
  buildWokwiDownlinkCommand,
  parseWokwiReplayJsonl,
  parseWokwiTelemetryPayload,
  runVerticalSlice24h,
} from './simulation/vertical-slice.ts';
export type {
  VerticalSliceOptions,
  VerticalSliceRun,
  VerticalSliceStepLosses,
  VerticalSliceStepSnapshot,
  VerticalSliceTierStatus,
  WokwiDownlinkCommand,
  WokwiTelemetryFrame,
} from './simulation/vertical-slice.ts';

export {
  DEFAULT_PRIORITY_SHED_ORDER,
  classifyApplianceTier,
  hilTierForPriority,
  projectApplianceTierIndicators,
  resolveShedOrder,
} from './household/tiers.ts';
export type {
  ApplianceHilTier,
  ApplianceTierClassification,
  ApplianceTierLabel,
  ApplianceTierProjection,
} from './household/tiers.ts';
export {
  ALL_APPLIANCE_STATES,
  ALLOWED_APPLIANCE_TRANSITIONS,
  advanceApplianceStep,
  createApplianceRuntimeState,
  createHouseholdApplianceModel,
  isNonInterruptibleAppliance,
  toSimulationEventInput,
  transitionApplianceState,
} from './household/state-machine.ts';
export type {
  ApplianceRuntimeState,
  ApplianceState,
  ApplianceTransitionReason,
  ApplianceTransitionRecord,
  ApplianceTransitionResult,
} from './household/state-machine.ts';
export {
  CORE_APPLIANCE_CATALOGUE,
  buildHouseTwinBinding,
  createDailyStepGridForScenario,
  createHouseholdPreset,
  deriveApplianceCycleSpec,
  isMinuteInWindow,
  parseClockMinutes,
  simulateHouseholdLoadTrace,
} from './household/catalogue.ts';
export type {
  ApplianceCycleSpec,
  ApplianceEnergyTotal,
  ApplianceStepLoad,
  ApplianceTwinEntity,
  HouseholdLoadTrace,
  HouseholdPresetName,
  HouseholdStepTrace,
  HouseTwinBinding,
  OccupancyPeriod,
  RoomTwinEntity,
} from './household/catalogue.ts';
export { applyUserHouseholdAction } from './household/actions.ts';
export type { UserActionOutcome, UserHouseholdAction } from './household/actions.ts';

export { createDecisionExplanation, validateDecisionExplanations } from './ems/explanations.ts';
export type {
  DecisionAlternative,
  DecisionControllerKind,
  DecisionExplanation,
  DecisionForecastSnapshot,
} from './ems/explanations.ts';
export {
  BASELINE_DECISION_TABLE,
  buildHilTierCommandFromBaseline,
  createBaselineScheduler,
  evaluateBaselineStep,
} from './ems/baseline.ts';
export type {
  BaselineDecisionRow,
  BaselineHardwareLimits,
  BaselineShedState,
  BaselineStepDecision,
  BaselineStepInput,
  BaselineSurplusAllocation,
} from './ems/baseline.ts';
export { SCHEDULER_OBJECTIVE_SPEC, planHorizonSchedule } from './ems/scheduler.ts';
export type {
  FlexibleTaskPlacement,
  ForecastHorizonStep,
  ScheduleConstraintViolation,
  SchedulePlan,
  SchedulePlanInput,
  SchedulePlanStep,
  ScheduleResult,
  SchedulerObjectiveSpec,
} from './ems/scheduler.ts';
export { solvePerfectForesightOracle } from './ems/oracle.ts';
export type {
  OracleSolverStatus,
  OracleSolverSummary,
  PerfectForesightOracleInput,
  PerfectForesightOracleResult,
} from './ems/oracle.ts';
export {
  computeComparisonInputManifestHash,
  formatComparisonCsv,
  runPairedPolicyComparison,
} from './ems/comparison.ts';
export type {
  ComparisonInputManifestInput,
  PairedComparisonInput,
  PairedComparisonResult,
  PolicyRunMetrics,
} from './ems/comparison.ts';

export { verifyModelDescriptorIntegrity } from './forecast/types.ts';
export type {
  DatasetManifest,
  ForecastBaselineName,
  ForecastHorizonMetric,
  ForecastModelDescriptor,
  ForecastPoint,
  ForecastTarget,
  LoadForecastSeries,
  ModelArtifactVerification,
  PvForecastSeries,
  RetentionGateEvaluation,
} from './forecast/types.ts';
export {
  LOAD_FEATURE_BOUNDS,
  LOAD_FEATURE_NAMES,
  LOAD_PREPROCESSING_VERSION,
  PV_FEATURE_BOUNDS,
  PV_FEATURE_NAMES,
  PV_PREPROCESSING_VERSION,
  buildLoadFeatureVector,
  buildPvFeatureVector,
} from './forecast/features.ts';
export type { FeatureBound, LoadFeatureInput, PvFeatureInput } from './forecast/features.ts';
export {
  forecastLoadWeatherDrivenBaseline,
  forecastPersistenceBaseline,
  forecastPvWeatherDrivenBaseline,
  forecastTimeOfDayBaseline,
} from './forecast/baselines.ts';
export type { BaselineSeriesResult, HistoricalObservation } from './forecast/baselines.ts';
export { evaluateModelRetentionGate, scoreForecastHorizons } from './forecast/metrics.ts';
export type { HorizonErrorSample } from './forecast/metrics.ts';
export { createModelHealthMonitor } from './forecast/health.ts';
export type {
  ModelHealthConfig,
  ModelHealthMonitor,
  ModelHealthSnapshot,
  ModelHealthStatus,
} from './forecast/health.ts';

export { diagnoseScenarioFaults } from './diagnostics/fault-attribution.ts';
export type {
  DiagnosticSeverity,
  FaultCauseKind,
  FaultDiagnosticRecord,
  RunFaultDiagnosisResult,
} from './diagnostics/fault-attribution.ts';
export {
  detectSystemAnomalies,
  evaluateAnomalyDetectionBenchmark,
} from './diagnostics/anomaly-detector.ts';
export type {
  AnomalyKind,
  FaultTypeAccuracyMetrics,
  InjectedFaultGroundTruth,
  ObservableDiagnosticStep,
  SystemAnomalyRecord,
} from './diagnostics/anomaly-detector.ts';

export type {
  Appliance,
  ApplianceProfile,
  BaselinePolicy,
  Battery,
  Degradation,
  Flexibility,
  Grid,
  Household,
  Inverter,
  OperatingMode,
  Outage,
  Policies,
  Priority,
  Provenance,
  ProvenanceClass,
  Pv,
  Room,
  Scenario,
  SchedulerPolicy,
  ShadingProfile,
  ShadingWindow,
  Simulation,
  Site,
  Tariff,
  TariffBand,
  TimestepMinutes,
  TimeWindow,
  Tracker,
  TrackerMountingMode,
  TrackerOptions,
  Weather,
} from './config/scenario.ts';

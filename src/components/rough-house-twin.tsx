'use client';

import { Component, type ReactNode, useState, useSyncExternalStore } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { VerticalSliceStepSnapshot } from '@dar-chams/engine';

const subscribeNoop = () => () => undefined;
let cachedWebglSupport: boolean | null = null;

interface RoughHouseTwinProps {
  readonly step: VerticalSliceStepSnapshot;
  readonly mountingMode: string;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

function Cutaway2dFallback({
  step,
  statusText,
}: {
  readonly step: VerticalSliceStepSnapshot;
  readonly statusText: string;
}) {
  const isDay = step.sunElevationDeg > 0;
  const sunNormX = Math.max(
    25,
    Math.min(375, 200 + Math.sin((step.sunAzimuthDeg * Math.PI) / 180) * 145),
  );
  const sunNormY = Math.max(18, Math.min(138, 138 - Math.max(0, step.sunElevationDeg) * 1.35));
  const socPct = Math.max(0, Math.min(100, step.batterySocPercent));
  const socBarHeight = Math.max(4, (socPct / 100) * 44);

  return (
    <div className="flex h-72 flex-col justify-between border border-rule bg-inset p-3">
      <svg
        viewBox="0 0 400 185"
        role="img"
        aria-label={`2D cutaway house fallback: solar elevation ${step.sunElevationDeg.toFixed(1)} degrees, tracker tilt ${step.trackerTiltDeg.toFixed(1)} degrees`}
        className="h-48 w-full border border-rule bg-surface"
      >
        <rect x="0" y="0" width="400" height="145" fill={isDay ? '#e8f1ee' : '#0b1b31'} />
        <rect x="0" y="145" width="400" height="40" fill={isDay ? '#cbd4d0' : '#16243b'} />

        {/* Solar arc guide */}
        <path
          d="M 45 140 Q 200 10 355 140"
          fill="none"
          stroke={isDay ? '#9fb2c2' : '#31445d'}
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />

        {/* Sun disc & beam */}
        {isDay ? (
          <>
            <line
              x1={sunNormX}
              y1={sunNormY}
              x2="200"
              y2="68"
              stroke="#efa51a"
              strokeWidth="1.5"
              strokeDasharray="3 3"
            />
            <circle cx={sunNormX} cy={sunNormY} r="10" fill="#efa51a" />
          </>
        ) : (
          <text x="20" y="28" fill="#cbd4d0" fontSize="10" fontFamily="monospace">
            Night stow
          </text>
        )}

        {/* Open cutaway house frame */}
        <rect
          x="105"
          y="80"
          width="190"
          height="65"
          fill="#f8faf9"
          stroke="#4e6177"
          strokeWidth="2"
        />
        {/* Pergola beam */}
        <rect x="95" y="74" width="210" height="6" fill="#4e6177" />

        {/* Battery SOC bay */}
        <rect
          x="122"
          y="92"
          width="24"
          height="48"
          fill="none"
          stroke="#2f4157"
          strokeWidth="1.5"
        />
        <rect x="125" y={138 - socBarHeight} width="18" height={socBarHeight} fill="#0f7b6c" />
        <text
          x="118"
          y="158"
          fill={isDay ? '#2f4157' : '#e2e8e5'}
          fontSize="9"
          fontFamily="monospace"
        >
          SOC {socPct.toFixed(0)}%
        </text>

        {/* 3 Load-tier proxy squares */}
        <rect
          x="190"
          y="112"
          width="18"
          height="18"
          fill={step.tiers.tier1On ? '#1456a0' : '#9fb2c2'}
        />
        <rect
          x="220"
          y="112"
          width="18"
          height="18"
          fill={step.tiers.tier2On ? '#efa51a' : '#9fb2c2'}
        />
        <rect
          x="250"
          y="112"
          width="18"
          height="18"
          fill={step.tiers.tier3On ? '#b02a52' : '#9fb2c2'}
        />
        <text x="191" y="139" fill="#2f4157" fontSize="8" fontFamily="monospace">
          T1 T2 T3
        </text>

        {/* Roof tracker beam pivoted around roof center (200, 66) */}
        <g transform={`translate(200 66) rotate(${-Math.min(75, step.trackerTiltDeg) * 0.6})`}>
          <rect x="-58" y="-5" width="116" height="8" rx="2" fill="#0b3a73" />
          <line x1="-54" y1="-6" x2="54" y2="-6" stroke="#1456a0" strokeWidth="2.5" />
        </g>
        <circle cx="200" cy="66" r="3.5" fill="#efa51a" />
      </svg>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-ink2">
        <span>{statusText}</span>
        <span>
          Sun (MET-09/10, S): elev {step.sunElevationDeg.toFixed(1)}° · az{' '}
          {step.sunAzimuthDeg.toFixed(0)}° · Tilt {step.trackerTiltDeg.toFixed(1)}°{' '}
          {step.trackerStowed ? '[STOWED]' : '[TRACKING]'}
        </span>
      </div>
    </div>
  );
}

class SceneErrorBoundary extends Component<
  { readonly children: ReactNode; readonly fallback: ReactNode },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function detectWebGLSupport(): boolean {
  if (cachedWebglSupport !== null) return cachedWebglSupport;
  try {
    const canvas = document.createElement('canvas');
    cachedWebglSupport = Boolean(
      window.WebGLRenderingContext && (canvas.getContext('webgl2') || canvas.getContext('webgl')),
    );
  } catch {
    cachedWebglSupport = false;
  }
  return cachedWebglSupport;
}

function sunPositionFromAngles(elevationDeg: number, azimuthDeg: number): [number, number, number] {
  const radius = 12;
  const elRad = (Math.max(-10, elevationDeg) * Math.PI) / 180;
  const azRad = (azimuthDeg * Math.PI) / 180;
  const x = radius * Math.cos(elRad) * Math.sin(azRad);
  const y = radius * Math.sin(elRad);
  const z = -radius * Math.cos(elRad) * Math.cos(azRad);
  return [x, y, z];
}

function HouseCutawayScene({ step }: { readonly step: VerticalSliceStepSnapshot }) {
  const isDay = step.sunElevationDeg > 0;
  const sunPos = sunPositionFromAngles(step.sunElevationDeg, step.sunAzimuthDeg);
  const yawRad = ((180 - step.trackerAzimuthDeg) * Math.PI) / 180;
  const tiltRad = (step.trackerTiltDeg * Math.PI) / 180;
  const socFillHeight = Math.max(0.08, step.batteryStateOfCharge * 0.9);

  return (
    <>
      <color attach="background" args={[isDay ? '#e2e8e5' : '#0b1b31']} />
      <ambientLight intensity={isDay ? 0.55 : 0.3} />
      <directionalLight
        position={sunPos}
        intensity={isDay ? 1.85 : 0.2}
        castShadow
        shadow-mapSize={[1024, 1024]}
      />

      {/* SunCalc directional sky marker */}
      {isDay ? (
        <mesh position={sunPos}>
          <sphereGeometry args={[0.45, 16, 16]} />
          <meshStandardMaterial color="#efa51a" emissive="#efa51a" emissiveIntensity={1.2} />
        </mesh>
      ) : null}

      {/* Ground pad */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]} receiveShadow>
        <planeGeometry args={[12, 12]} />
        <meshStandardMaterial color={isDay ? '#cbd4d0' : '#16243b'} />
      </mesh>

      {/* Cutaway floor & three open-front architectural walls */}
      <mesh position={[0, 0.05, 0]} receiveShadow>
        <boxGeometry args={[4.4, 0.12, 3.6]} />
        <meshStandardMaterial color="#f8faf9" />
      </mesh>
      <mesh position={[0, 1.1, -1.75]} castShadow receiveShadow>
        <boxGeometry args={[4.4, 2.0, 0.14]} />
        <meshStandardMaterial color="#e2e8e5" />
      </mesh>
      <mesh position={[-2.13, 1.1, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.14, 2.0, 3.6]} />
        <meshStandardMaterial color="#cbd4d0" />
      </mesh>
      <mesh position={[2.13, 1.1, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.14, 2.0, 3.6]} />
        <meshStandardMaterial color="#cbd4d0" />
      </mesh>

      {/* Battery SOC bay (inside left wall) */}
      <group position={[-1.4, 0.62, -0.9]}>
        <mesh>
          <boxGeometry args={[0.55, 1.0, 0.45]} />
          <meshStandardMaterial color="#2f4157" wireframe />
        </mesh>
        <mesh position={[0, -0.48 + socFillHeight / 2, 0]}>
          <boxGeometry args={[0.48, socFillHeight, 0.38]} />
          <meshStandardMaterial color="#0f7b6c" />
        </mesh>
      </group>

      {/* 3 Load-tier proxy cubes inside the cutaway */}
      <mesh position={[0.2, 0.35, -0.8]}>
        <boxGeometry args={[0.42, 0.42, 0.42]} />
        <meshStandardMaterial
          color={step.tiers.tier1On ? '#1456a0' : '#4e6177'}
          emissive={step.tiers.tier1On ? '#1456a0' : '#000000'}
          emissiveIntensity={step.tiers.tier1On ? 0.35 : 0}
        />
      </mesh>
      <mesh position={[0.85, 0.35, -0.8]}>
        <boxGeometry args={[0.42, 0.42, 0.42]} />
        <meshStandardMaterial
          color={step.tiers.tier2On ? '#efa51a' : '#4e6177'}
          emissive={step.tiers.tier2On ? '#efa51a' : '#000000'}
          emissiveIntensity={step.tiers.tier2On ? 0.35 : 0}
        />
      </mesh>
      <mesh position={[1.5, 0.35, -0.8]}>
        <boxGeometry args={[0.42, 0.42, 0.42]} />
        <meshStandardMaterial
          color={step.tiers.tier3On ? '#b02a52' : '#4e6177'}
          emissive={step.tiers.tier3On ? '#b02a52' : '#000000'}
          emissiveIntensity={step.tiers.tier3On ? 0.35 : 0}
        />
      </mesh>

      {/* Pergola support frame + pivoting PV array bound directly to tracker tilt & azimuth */}
      <mesh position={[0, 2.2, 0]} castShadow>
        <boxGeometry args={[4.6, 0.1, 3.8]} />
        <meshStandardMaterial color="#4e6177" />
      </mesh>
      <group position={[0, 2.55, 0]} rotation={[0, yawRad, 0]}>
        <group rotation={[tiltRad, 0, 0]}>
          <mesh castShadow receiveShadow>
            <boxGeometry args={[3.4, 0.08, 2.1]} />
            <meshStandardMaterial color="#0b3a73" metalness={0.35} roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.05, 0]}>
            <boxGeometry args={[3.2, 0.02, 1.9]} />
            <meshStandardMaterial color="#1456a0" metalness={0.45} roughness={0.25} />
          </mesh>
        </group>
      </group>

      <OrbitControls enablePan={false} minDistance={5} maxDistance={16} />
    </>
  );
}

export function RoughHouseTwin({ step, mountingMode }: RoughHouseTwinProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
  const webglAvailable = useSyncExternalStore(subscribeNoop, detectWebGLSupport, () => true);
  const [enabled3d, setEnabled3d] = useState(true);

  const show3dCanvas = mounted && enabled3d && webglAvailable;
  const fallbackStatus = !mounted
    ? '2D cutaway view (hydrating 3D WebGL scene…).'
    : !webglAvailable
      ? 'WebGL unavailable — automatic 2D cutaway fallback active.'
      : '2D cutaway fallback (FR-TWN-05 — simulation & telemetry continue).';

  return (
    <div className="border border-rule bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
            Task 04A.2 · Rough 3D Cutaway Twin ({mountingMode})
          </p>
          <h3 className="mt-1 font-display text-lg text-ink">
            Roof PV tilt {step.trackerTiltDeg.toFixed(1)}° · Azimuth{' '}
            {step.trackerAzimuthDeg.toFixed(0)}° {step.trackerStowed ? '(Stowed)' : '(Active)'}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => setEnabled3d((prev) => !prev)}
          disabled={!webglAvailable}
          className="border border-rule2 bg-inset px-3 py-1 font-mono text-[11px] text-ink uppercase hover:border-blue disabled:opacity-50"
        >
          {enabled3d ? 'Disable 3D' : 'Enable 3D'}
        </button>
      </div>

      {show3dCanvas ? (
        <SceneErrorBoundary
          fallback={
            <Cutaway2dFallback
              step={step}
              statusText="3D WebGL context crashed or unavailable; 2D cutaway fallback active."
            />
          }
        >
          <div className="h-72 w-full border border-rule">
            <Canvas
              shadows
              dpr={[1, 1.5]}
              frameloop="demand"
              camera={{ position: [6.8, 5.2, 7.6], fov: 42 }}
            >
              <HouseCutawayScene step={step} />
            </Canvas>
          </div>
        </SceneErrorBoundary>
      ) : (
        <Cutaway2dFallback step={step} statusText={fallbackStatus} />
      )}
    </div>
  );
}

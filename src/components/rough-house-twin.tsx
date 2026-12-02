'use client';

import { Component, type ReactNode, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { VerticalSliceStepSnapshot } from '@dar-chams/engine';

interface RoughHouseTwinProps {
  readonly step: VerticalSliceStepSnapshot;
  readonly mountingMode: string;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

class SceneErrorBoundary extends Component<{ readonly children: ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-72 items-center justify-center border border-rule bg-inset p-4 text-center text-xs text-ink2">
          3D WebGL context unavailable in this browser; telemetry and 2D controls remain active.
        </div>
      );
    }
    return this.props.children;
  }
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
  const [enabled3d, setEnabled3d] = useState(true);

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
          className="border border-rule2 bg-inset px-3 py-1 font-mono text-[11px] text-ink uppercase hover:border-blue"
        >
          {enabled3d ? 'Disable 3D' : 'Enable 3D'}
        </button>
      </div>

      {enabled3d ? (
        <SceneErrorBoundary>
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
        <div className="flex h-72 flex-col justify-center gap-2 border border-rule bg-inset p-5 font-mono text-xs text-ink2">
          <p>
            3D viewport disabled (FR-TWN-05 parity check — simulation &amp; telemetry continue).
          </p>
          <p>
            Sun (MET-09/10, S): elev {step.sunElevationDeg.toFixed(1)}°, az{' '}
            {step.sunAzimuthDeg.toFixed(0)}°
          </p>
          <p>
            Panel target: tilt {step.trackerTiltDeg.toFixed(1)}°, azimuth{' '}
            {step.trackerAzimuthDeg.toFixed(0)}° {step.trackerStowed ? '[STOWED]' : '[TRACKING]'}
          </p>
        </div>
      )}
    </div>
  );
}

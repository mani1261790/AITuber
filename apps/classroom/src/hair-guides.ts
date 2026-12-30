import type { VRM, VRMSpringBoneJoint, VRMSpringBoneCollider } from "@pixiv/three-vrm";
import { MathUtils, Matrix4, Quaternion, Vector3 } from "three";

// Long side locks, tied centre locks and two short face-framing locks in v11.
// Curve the tips in the head frame. The bow and fringe retain their own rig.
const locks = [
  { id: "09", side: -1, tied: false, front: false },
  { id: "12", side: 1, tied: false, front: false },
  { id: "11", side: -1, tied: true, front: false },
  { id: "13", side: 1, tied: true, front: false },
  { id: "14", side: 1, tied: false, front: true },
  { id: "15", side: -1, tied: false, front: true },
];
// The second tier shares the root frames with v11, but has its own inertia.
const layeredLocks = [...locks, ...locks.map((lock, i) => ({ ...lock, id: String(i + 19) }))];
type Lock = (typeof locks)[number];

function segment(joint: VRMSpringBoneJoint, lock: Lock, t: number, layered: boolean) {
  const { bone, child } = joint;
  const axis = child ? child.position.clone() : bone.position.clone().setLength(0.07);
  const direction = axis.clone().applyQuaternion(bone.quaternion);
  // Slight separation through the middle, turning back in at the ends.
  const fan = lock.front ? 0.04 : lock.tied ? -0.09 : 0.045;
  direction.x += axis.length() * lock.side * fan * Math.sin(1.5 * Math.PI * t);
  direction.z += axis.length() * (lock.front ? -0.23 * t : 0.13 * Math.sin(2 * Math.PI * t));
  direction.setLength(axis.length());
  const stiffness = (lock.front ? 610 : lock.tied ? 195 : 155) + (lock.tied ? 1850 : 1050) * (1 - t) ** 2;
  const outer = Number(lock.id) >= 19;
  const free = layered ? MathUtils.smoothstep(t, 0.08, 0.87) : 0;
  const drag = lock.front ? 21 : 10 + 10 * (1 - t);
  return {
    joint,
    carry: lock.front ? 0.88 : 0.42,
    axis: axis.normalize(),
    direction,
    stiffness: stiffness * (1 - free * (lock.front ? 0.54 : outer ? 0.74 : 0.59)),
    bending: 155 * (1 - free * (outer ? 0.68 : 0.47)),
    drag: drag * (1 - free * (outer ? 0.6 : 0.42)),
    last: new Vector3(),
    goal: new Vector3(),
    p: new Vector3(),
    velocity: new Vector3(),
    shown: new Vector3(),
    length: direction.length(),
  };
}

/** Inextensible guide chains. Root motion drives a damped world-space solve,
 * then the solved directions rotate the original skinned locks. */
export function createHairGuides(vrm: VRM) {
  const manager = vrm.springBoneManager;
  if (!manager) return;
  const all = [...manager.joints];
  const left = vrm.humanoid.getRawBoneNode("leftUpperArm");
  const right = vrm.humanoid.getRawBoneNode("rightUpperArm");
  const shoulders = new Vector3(),
    back = new Vector3(),
    up = new Vector3(0, 1, 0);
  const layered = all.some((j) => j.bone.name === "J_Sec_Hair1_19");
  const chains = (layered ? layeredLocks : locks).flatMap((lock) => {
    const joints = all
      .filter((j) => /^J_Sec_Hair\d+_/.test(j.bone.name) && j.bone.name.endsWith("_" + lock.id))
      .sort((a, b) => a.bone.name.localeCompare(b.bone.name));
    const root = joints[0]?.bone;
    if (
      !root?.parent ||
      joints.length < 2 ||
      joints.some((j, i) => i > 0 && j.bone.parent !== joints[i - 1]!.bone)
    )
      return [];
    const links = joints.map((joint, i) => segment(joint, lock, (i + 1) / joints.length, layered));
    // Only one integrator may write to each joint.
    joints.forEach((j) => manager.deleteJoint(j));
    return [
      {
        behindShoulder: !lock.front && !lock.tied,
        root,
        parent: root.parent,
        links,
        anchor: new Vector3(),
        last: new Vector3(),
        start: new Vector3(),
      },
    ];
  });
  const normal = new Vector3(),
    offset = new Vector3(),
    target = new Vector3(),
    previous = new Vector3();
  const rotation = new Quaternion(),
    q = new Quaternion(),
    inverse = new Quaternion();
  const frames = new Map<VRMSpringBoneCollider, Matrix4>();
  for (const { links } of chains)
    for (const { joint } of links) {
      for (const group of joint.colliderGroups)
        for (const collider of group.colliders) frames.set(collider, new Matrix4());
    }
  const tangent = new Vector3(),
    bend = new Vector3();
  let ready = false;
  return (seconds: number) => {
    const scale = vrm.scene.scale.y,
      dt = MathUtils.clamp(seconds, 0, 1 / 30);
    const steps = Math.max(1, Math.ceil(dt * 120 - 1e-6)),
      h = dt / steps;
    // The avatar is scaled for the classroom. Use rig metres for both
    // positions and radii, including the shoulder and sleeve capsules.
    for (const [collider, frame] of frames) {
      frame.copy(collider.colliderMatrix);
      frame.setPosition(offset.setFromMatrixPosition(frame).divideScalar(scale));
      frame.scale(offset.setScalar(1 / scale));
    }
    if (left && right) {
      const l = shoulders.setFromMatrixPosition(left.matrixWorld);
      const r = offset.setFromMatrixPosition(right.matrixWorld);
      back.subVectors(r, l).cross(up).normalize();
      shoulders.lerp(r, 0.5).divideScalar(scale);
    }
    for (const chain of chains) {
      const { root, parent, links, anchor, last, start } = chain;
      last.copy(anchor);
      anchor.setFromMatrixPosition(root.matrixWorld).divideScalar(scale);
      const reset = !ready || anchor.distanceTo(last) > 0.3;
      if (reset) last.copy(anchor);
      parent.getWorldQuaternion(rotation);
      target.copy(anchor);
      for (const link of links) {
        link.last.copy(link.goal);
        link.goal.copy(target.add(offset.copy(link.direction).applyQuaternion(rotation)));
        if (reset) {
          link.last.copy(link.goal);
          link.p.copy(link.goal);
          link.velocity.setScalar(0);
        }
      }
      for (let step = 1; step <= steps && h > 0; step++) {
        start.lerpVectors(last, anchor, step / steps);
        for (const link of links) {
          const { p, velocity, joint, length } = link;
          previous.copy(p);
          target.lerpVectors(link.last, link.goal, step / steps);
          velocity.addScaledVector(offset.subVectors(target, p), h * link.stiffness);
          // A local bending force stops a lone tip folding back onto its lock.
          tangent.copy(link.direction).applyQuaternion(rotation);
          bend.subVectors(p, start).sub(tangent);
          velocity.addScaledVector(bend, -h * link.bending);
          velocity.y -= 9.81 * h;
          // Dissipation relative to the moving head reduces steady wind-up
          // during travel while preserving acceleration and rotational lag.
          const loss = 1 - Math.exp(-h * link.drag);
          velocity
            .multiplyScalar(1 - loss)
            .addScaledVector(offset.subVectors(anchor, last), (loss * link.carry) / dt);
          p.addScaledVector(velocity, h);
          // Follow-the-leader length projection after prediction and contact.
          p.sub(start).setLength(length).add(start);
          // Keep the side locks on the back side of the sleeve. Otherwise a
          // capsule can catch a tip on its outer side and release it abruptly.
          if (chain.behindShoulder && left && right) {
            const depth = offset.subVectors(p, shoulders).dot(back);
            const clearance = 0.082 - 0.031 * MathUtils.smoothstep(p.y - shoulders.y, 0, 0.13);
            if (depth < clearance)
              p.addScaledVector(back, clearance - depth)
                .sub(start)
                .setLength(length)
                .add(start);
          }
          for (const group of joint.colliderGroups)
            for (const collider of group.colliders) {
              const colliderFrame = frames.get(collider)!;
              const gap = collider.shape.calculateCollision(colliderFrame, p, joint.settings.hitRadius, normal);
              if (gap < 0 && Number.isFinite(normal.x))
                p.addScaledVector(normal, -gap).sub(start).setLength(length).add(start);
            }
          if (layered) {
            // Limit the bend of any one guide segment about its styled tangent.
            // The constraint prevents a short link inverting on the shoulder.
            const chord = bend.subVectors(p, start).sub(tangent);
            if (chord.lengthSq() > 0.49 * length * length) {
              p.copy(tangent)
                .add(chord.setLength(0.7 * length))
                .setLength(length)
                .add(start);
            }
          }
          velocity
            .subVectors(p, previous)
            .multiplyScalar(1 / h)
            .clampLength(0, 3);
          start.copy(p);
        }
      }
      start.copy(anchor);
      for (const { joint, axis, p, shown } of links) {
        const bone = joint.bone;
        inverse.copy(rotation).invert();
        offset.subVectors(p, start).normalize();
        if (layered) {
          // The wide cards extend beyond their guide. Smooth a sharp contact
          // impulse in world space without feeding the render pose into physics.
          if (reset) shown.copy(offset);
          else shown.lerp(offset, 1 - Math.exp(-dt * 32)).normalize();
          offset.copy(shown);
        }
        q.setFromUnitVectors(axis, offset.applyQuaternion(inverse));
        bone.quaternion.copy(q);
        bone.updateMatrix();
        rotation.multiply(q);
        start.copy(p);
      }
      root.updateMatrixWorld(true);
    }
    ready = true;
    return chains;
  };
}

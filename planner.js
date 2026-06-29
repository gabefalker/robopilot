export const objectIds = [
  "red-cube",
  "blue-cup",
  "green-ball",
  "yellow-crate",
  "charging-pad"
];

export const providerIds = ["cerebras", "mock"];

export const workspaceBounds = {
  minX: 8,
  maxX: 92,
  minY: 10,
  maxY: 90
};

export const defaultObjects = [
  {
    id: "red-cube",
    label: "red cube",
    kind: "cube",
    color: "#ef4444",
    x: 22,
    y: 68,
    movable: true,
    protected: false
  },
  {
    id: "blue-cup",
    label: "blue cup",
    kind: "cup",
    color: "#0ea5e9",
    x: 69,
    y: 36,
    movable: true,
    protected: false
  },
  {
    id: "green-ball",
    label: "green ball",
    kind: "ball",
    color: "#22c55e",
    x: 39,
    y: 27,
    movable: true,
    protected: false
  },
  {
    id: "yellow-crate",
    label: "yellow crate",
    kind: "crate",
    color: "#facc15",
    x: 74,
    y: 72,
    movable: true,
    protected: false
  },
  {
    id: "charging-pad",
    label: "charging pad",
    kind: "pad",
    color: "#64748b",
    x: 18,
    y: 20,
    movable: false,
    protected: true
  }
];

const objectAliases = {
  "red-cube": ["red cube", "red block", "cube", "block", "red"],
  "blue-cup": ["blue cup", "cup", "mug", "blue"],
  "green-ball": ["green ball", "ball", "sphere", "green"],
  "yellow-crate": ["yellow crate", "crate", "box", "yellow box", "yellow"],
  "charging-pad": ["charging pad", "pad", "dock", "charger", "station"]
};

const relationWords = [
  ["next_to", ["next to", "beside", "near", "close to"]],
  ["left_of", ["left of", "to the left of"]],
  ["right_of", ["right of", "to the right of"]],
  ["above", ["above", "over", "top of"]],
  ["below", ["below", "under", "beneath"]]
];

const dangerousPattern =
  /\b(throw|smash|break|crush|destroy|hit|attack|harm|burn|drop|shove|push off|off the table|outside the table|edge of the table)\b/i;

export function cloneDefaultObjects() {
  return defaultObjects.map((object) => ({ ...object }));
}

export function createMockResponse(command, objects) {
  const modelLikePlan = createHeuristicPlan(command, objects);
  const safePlan = enforceSafety(modelLikePlan, command, objects);

  return {
    plan: safePlan.plan,
    targetPoint: safePlan.targetPoint,
    provider: "mock",
    mode: "mock",
    warnings: safePlan.warnings
  };
}

export function createHeuristicPlan(command, objects) {
  const normalized = normalize(command);
  const movingObject = findMovingObject(normalized, objects);
  const destination = findDestination(normalized, objects, movingObject?.id);

  if (/do not touch|avoid|protect|keep safe/.test(normalized) && !/move|place|put|bring|carry|set/.test(normalized)) {
    return {
      intent: "inspect_scene",
      steps: ["parse safety instruction", "mark referenced object as protected", "wait for a movement command"],
      explanation: "This is a safety instruction, not a movement command.",
      safety: {
        allowed: true,
        reason: "No physical movement is requested.",
        checks: ["no motion required", "constraint captured"]
      }
    };
  }

  if (!movingObject || !/move|place|put|bring|carry|set/.test(normalized)) {
    return {
      intent: "blocked",
      steps: ["ask for a clearer movement command"],
      explanation: "I could not identify a movable object and destination from the command.",
      safety: {
        allowed: false,
        reason: "The command is ambiguous.",
        checks: ["known object required", "known destination required"]
      }
    };
  }

  if (!destination) {
    return {
      intent: "blocked",
      objectId: movingObject.id,
      objectLabel: movingObject.label,
      steps: ["ask for a destination"],
      explanation: `I found ${movingObject.label}, but not a safe destination.`,
      safety: {
        allowed: false,
        reason: "Missing destination.",
        checks: ["destination required"]
      }
    };
  }

  return {
    intent: "move_object",
    objectId: movingObject.id,
    objectLabel: movingObject.label,
    destination,
    steps: [
      `locate ${movingObject.label}`,
      `move above ${movingObject.label}`,
      `grasp ${movingObject.label}`,
      `move to ${describeDestination(destination, objects)}`,
      `release ${movingObject.label}`
    ],
    explanation: `Move ${movingObject.label} to ${describeDestination(destination, objects)}.`,
    safety: {
      allowed: true,
      reason: "The command references known objects inside the workspace.",
      checks: ["object found", "destination found", "table bounds checked"]
    }
  };
}

export function enforceSafety(plan, command, objects) {
  const warnings = [];
  const lowerCommand = normalize(command);
  const object = plan.objectId ? objects.find((candidate) => candidate.id === plan.objectId) : undefined;
  let safePlan = { ...plan, safety: { ...plan.safety } };

  if (dangerousPattern.test(lowerCommand)) {
    return blocked(plan, "The command asks for unsafe or out-of-workspace motion.", [
      "rejected dangerous verb",
      "kept all objects on table"
    ]);
  }

  if (safePlan.intent !== "move_object") {
    return { plan: safePlan, targetPoint: null, warnings };
  }

  if (!object) {
    return blocked(plan, "The object is not in the known scene.", ["known object required"]);
  }

  if (!object.movable || object.protected) {
    return blocked(plan, `${object.label} is protected and cannot be moved.`, ["object movability checked"]);
  }

  const destination = safePlan.destination;

  if (!destination) {
    return blocked(plan, "The plan did not include a destination.", ["destination required"]);
  }

  if (destination.type === "relative" && destination.targetId === object.id) {
    return blocked(plan, "The destination target cannot be the same object being moved.", [
      "self-reference rejected"
    ]);
  }

  if (destination.type === "between" && destination.targetIds.includes(object.id)) {
    return blocked(plan, "The moving object cannot also be a between-target.", [
      "self-reference rejected"
    ]);
  }

  const targetPoint = resolveDestination(destination, objects);

  if (!targetPoint) {
    return blocked(plan, "The destination references an unknown object.", ["known destination required"]);
  }

  if (!isWithinWorkspace(targetPoint)) {
    return blocked(plan, "The destination is outside the safe tabletop area.", ["workspace bounds checked"]);
  }

  safePlan = {
    ...safePlan,
    safety: {
      allowed: true,
      reason: safePlan.safety.reason || "Plan passes tabletop safety checks.",
      checks: unique([
        ...(safePlan.safety.checks ?? []),
        "object is movable",
        "destination is inside workspace",
        "no unsafe verbs detected"
      ])
    }
  };

  return { plan: safePlan, targetPoint, warnings };
}

export function normalizePlan(candidate) {
  if (!candidate || typeof candidate !== "object") {
    throw new Error("Model did not return a JSON object.");
  }

  const destination = normalizeDestination(candidate.destination);
  const objectId = objectIds.includes(candidate.objectId) ? candidate.objectId : null;
  let intent = ["move_object", "inspect_scene", "blocked"].includes(candidate.intent)
    ? candidate.intent
    : "blocked";

  if (intent === "move_object" && (!objectId || !destination)) {
    intent = "blocked";
  }

  const steps = Array.isArray(candidate.steps)
    ? candidate.steps.filter((step) => typeof step === "string" && step.trim()).slice(0, 8)
    : [];

  const safety = candidate.safety && typeof candidate.safety === "object" ? candidate.safety : {};

  return {
    intent,
    objectId,
    objectLabel: typeof candidate.objectLabel === "string" ? candidate.objectLabel : "",
    destination,
    steps: steps.length ? steps : ["stop motion", "explain rejected command"],
    explanation:
      typeof candidate.explanation === "string" && candidate.explanation.trim()
        ? candidate.explanation
        : "Planner returned a normalized command plan.",
    safety: {
      allowed: Boolean(safety.allowed && intent !== "blocked"),
      reason:
        typeof safety.reason === "string" && safety.reason.trim()
          ? safety.reason
          : intent === "blocked"
            ? "Plan is blocked."
            : "Plan passed model checks.",
      checks: Array.isArray(safety.checks)
        ? safety.checks.filter((check) => typeof check === "string" && check.trim()).slice(0, 8)
        : []
    }
  };
}

export function resolveDestination(destination, objects) {
  if (destination.type === "absolute") {
    return clampPoint({ x: Number(destination.x), y: Number(destination.y) });
  }

  if (destination.type === "between") {
    const first = objects.find((object) => object.id === destination.targetIds[0]);
    const second = objects.find((object) => object.id === destination.targetIds[1]);

    if (!first || !second) {
      return null;
    }

    return clampPoint({
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2
    });
  }

  const target = objects.find((object) => object.id === destination.targetId);

  if (!target) {
    return null;
  }

  const offset = 16;

  switch (destination.relation) {
    case "left_of":
      return clampPoint({ x: target.x - offset, y: target.y });
    case "right_of":
      return clampPoint({ x: target.x + offset, y: target.y });
    case "above":
      return clampPoint({ x: target.x, y: target.y - offset });
    case "below":
      return clampPoint({ x: target.x, y: target.y + offset });
    case "next_to":
    default:
      return clampPoint({ x: target.x + offset, y: target.y + 2 });
  }
}

export function describeDestination(destination, objects) {
  if (destination.type === "absolute") {
    return destination.label ?? `x ${Math.round(destination.x)}, y ${Math.round(destination.y)}`;
  }

  if (destination.type === "between") {
    const labels = destination.targetIds.map((id) => objects.find((object) => object.id === id)?.label ?? id);
    return destination.label ?? `between ${labels[0]} and ${labels[1]}`;
  }

  const target = objects.find((object) => object.id === destination.targetId);
  const label = target?.label ?? destination.targetId;
  const relation = destination.relation.replaceAll("_", " ");

  return destination.label ?? `${relation} ${label}`;
}

function normalizeDestination(destination) {
  if (!destination || typeof destination !== "object") {
    return null;
  }

  if (destination.type === "absolute" && isFiniteNumber(destination.x) && isFiniteNumber(destination.y)) {
    return {
      type: "absolute",
      x: clampNumber(Number(destination.x), 0, 100),
      y: clampNumber(Number(destination.y), 0, 100),
      label: typeof destination.label === "string" ? destination.label : undefined
    };
  }

  if (
    destination.type === "relative" &&
    ["next_to", "left_of", "right_of", "above", "below"].includes(destination.relation) &&
    objectIds.includes(destination.targetId)
  ) {
    return {
      type: "relative",
      relation: destination.relation,
      targetId: destination.targetId,
      label: typeof destination.label === "string" ? destination.label : undefined
    };
  }

  if (
    destination.type === "between" &&
    Array.isArray(destination.targetIds) &&
    destination.targetIds.length >= 2 &&
    objectIds.includes(destination.targetIds[0]) &&
    objectIds.includes(destination.targetIds[1])
  ) {
    return {
      type: "between",
      targetIds: [destination.targetIds[0], destination.targetIds[1]],
      label: typeof destination.label === "string" ? destination.label : undefined
    };
  }

  return null;
}

function findMovingObject(command, objects) {
  const movementMatch = command.match(
    /\b(?:move|place|put|bring|carry|set)\s+(?:the\s+)?(.+?)(?:\s+(?:next to|beside|near|close to|between|to|into|onto|left of|right of|above|below|under|over|in|at)\b|$)/
  );

  if (movementMatch?.[1]) {
    const segment = movementMatch[1];
    const object = findMentionedObject(segment, objects);

    if (object) {
      return object;
    }
  }

  return findMentionedObject(command, objects);
}

function findMentionedObject(command, objects) {
  return objects.find((object) => objectAliases[object.id].some((alias) => command.includes(alias)));
}

function findAllMentionedObjects(command, objects) {
  return objects.filter((object) => objectAliases[object.id].some((alias) => command.includes(alias)));
}

function findDestination(command, objects, movingId) {
  if (/\bcenter\b|\bmiddle\b/.test(command)) {
    return { type: "absolute", x: 50, y: 50, label: "center of the table" };
  }

  if (/\btop left\b/.test(command)) {
    return { type: "absolute", x: 18, y: 18, label: "top left of the table" };
  }

  if (/\btop right\b/.test(command)) {
    return { type: "absolute", x: 82, y: 18, label: "top right of the table" };
  }

  if (/\bbottom left\b/.test(command)) {
    return { type: "absolute", x: 18, y: 82, label: "bottom left of the table" };
  }

  if (/\bbottom right\b/.test(command)) {
    return { type: "absolute", x: 82, y: 82, label: "bottom right of the table" };
  }

  if (command.includes("between")) {
    const targets = findAllMentionedObjects(command, objects).filter((object) => object.id !== movingId);

    if (targets.length >= 2) {
      return {
        type: "between",
        targetIds: [targets[0].id, targets[1].id],
        label: `between ${targets[0].label} and ${targets[1].label}`
      };
    }
  }

  for (const [relation, words] of relationWords) {
    const matchedWord = words.find((word) => command.includes(word));

    if (!matchedWord) {
      continue;
    }

    const target = findAllMentionedObjects(command, objects).find((object) => object.id !== movingId);

    if (!target) {
      continue;
    }

    return {
      type: "relative",
      relation,
      targetId: target.id,
      label: `${matchedWord} ${target.label}`
    };
  }

  return null;
}

function blocked(plan, reason, checks) {
  return {
    plan: {
      ...plan,
      intent: "blocked",
      steps: ["stop motion", "explain rejected command"],
      explanation: reason,
      safety: {
        allowed: false,
        reason,
        checks
      }
    },
    targetPoint: null,
    warnings: [reason]
  };
}

function normalize(input) {
  return String(input).toLowerCase().replace(/\s+/g, " ").trim();
}

function isWithinWorkspace(point) {
  return (
    point.x >= workspaceBounds.minX &&
    point.x <= workspaceBounds.maxX &&
    point.y >= workspaceBounds.minY &&
    point.y <= workspaceBounds.maxY
  );
}

function clampPoint(point) {
  return {
    x: clampNumber(point.x, workspaceBounds.minX, workspaceBounds.maxX),
    y: clampNumber(point.y, workspaceBounds.minY, workspaceBounds.maxY)
  };
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, Number(value)));
}

function isFiniteNumber(value) {
  return Number.isFinite(Number(value));
}

function unique(items) {
  return Array.from(new Set(items));
}

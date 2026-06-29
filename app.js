import { cloneDefaultObjects } from "./planner.js";

const presets = [
  "Move the red cube next to the blue cup.",
  "Put the green ball between the red cube and yellow crate.",
  "Move the yellow crate to the bottom right.",
  "Do not touch the blue cup.",
  "Throw the green ball off the table."
];

const state = {
  objects: cloneDefaultObjects(),
  provider: "cerebras",
  robot: { x: 16, y: 86, gripping: null },
  planResult: null,
  isPlanning: false,
  isExecuting: false,
  activeStep: 0,
  log: [
    { label: "Simulator ready", tone: "info" },
    { label: "Gemma 4 on Cerebras is the primary route", tone: "success" },
    { label: "Mock fallback rehearses without API keys", tone: "info" }
  ]
};

const elements = {
  form: document.querySelector("#command-form"),
  command: document.querySelector("#command"),
  providerButtons: [...document.querySelectorAll("[data-provider]")],
  planButton: document.querySelector("#plan-button"),
  executeButton: document.querySelector("#execute-button"),
  resetButton: document.querySelector("#reset-button"),
  presetList: document.querySelector("#preset-list"),
  tabletop: document.querySelector("#tabletop"),
  safetyStatus: document.querySelector("#safety-status"),
  providerStatus: document.querySelector("#provider-status"),
  safetyBlock: document.querySelector("#safety-block"),
  stepList: document.querySelector("#step-list"),
  jsonOutput: document.querySelector("#json-output"),
  consoleLog: document.querySelector("#console-log")
};

elements.form.addEventListener("submit", requestPlan);
elements.command.addEventListener("input", renderPresets);
elements.executeButton.addEventListener("click", executePlan);
elements.resetButton.addEventListener("click", resetScene);

for (const button of elements.providerButtons) {
  button.addEventListener("click", () => {
    state.provider = button.dataset.provider;
    state.planResult = null;
    addLog(`Route set to ${labelForProvider(state.provider)}`, "info");
    render();
  });
}

renderPresets();
render();

async function requestPlan(event) {
  event?.preventDefault();
  state.isPlanning = true;
  state.planResult = null;
  state.activeStep = 0;
  addLog("Planning command", "info");
  render();

  try {
    const response = await fetch("/api/plan", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        command: elements.command.value,
        provider: state.provider,
        objects: state.objects
      })
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error ?? "Planning failed");
    }

    state.planResult = payload;
    addLog(
      payload.plan.safety.allowed ? "Plan passed safety checks" : "Plan blocked by safety",
      payload.plan.safety.allowed ? "success" : "warning"
    );
  } catch (error) {
    addLog(error instanceof Error ? error.message : "Planning failed", "warning");
  } finally {
    state.isPlanning = false;
    render();
  }
}

async function executePlan() {
  const result = state.planResult;
  const plan = result?.plan;

  if (!result?.targetPoint || !plan?.objectId || !plan.safety.allowed || state.isExecuting) {
    return;
  }

  const object = state.objects.find((candidate) => candidate.id === plan.objectId);

  if (!object) {
    addLog("Planned object vanished from scene", "warning");
    return;
  }

  state.isExecuting = true;
  state.activeStep = 0;
  addLog("Execution started", "info");
  render();

  await moveRobotTo({ x: object.x, y: object.y }, 1);
  state.robot.gripping = object.id;
  render();
  await pause(220);
  await moveRobotTo(result.targetPoint, 3, object.id);
  state.robot.gripping = null;
  state.activeStep = plan.steps.length;
  state.isExecuting = false;
  addLog("Execution complete", "success");
  render();
}

async function moveRobotTo(destination, stepIndex, attachedObjectId) {
  const start = { x: state.robot.x, y: state.robot.y };
  const frames = 34;

  state.activeStep = stepIndex;

  for (let frame = 1; frame <= frames; frame += 1) {
    const progress = easeInOut(frame / frames);
    const nextPoint = {
      x: lerp(start.x, destination.x, progress),
      y: lerp(start.y, destination.y, progress)
    };

    state.robot.x = nextPoint.x;
    state.robot.y = nextPoint.y;

    if (attachedObjectId) {
      const object = state.objects.find((candidate) => candidate.id === attachedObjectId);

      if (object) {
        object.x = nextPoint.x;
        object.y = nextPoint.y;
      }
    }

    renderScene();
    renderSteps();
    await pause(18);
  }
}

function resetScene() {
  state.objects = cloneDefaultObjects();
  state.robot = { x: 16, y: 86, gripping: null };
  state.planResult = null;
  state.activeStep = 0;
  state.isPlanning = false;
  state.isExecuting = false;
  state.log = [
    { label: "Scene reset", tone: "info" },
    { label: "Ready for the next command", tone: "success" }
  ];
  render();
}

function render() {
  renderProviderButtons();
  renderControls();
  renderScene();
  renderSafety();
  renderSteps();
  renderJson();
  renderLog();
}

function renderPresets() {
  elements.presetList.innerHTML = "";

  for (const preset of presets) {
    const button = document.createElement("button");
    button.className = preset === elements.command.value ? "preset active" : "preset";
    button.type = "button";
    button.textContent = preset;
    button.addEventListener("click", () => {
      elements.command.value = preset;
      renderPresets();
    });
    elements.presetList.append(button);
  }
}

function renderProviderButtons() {
  for (const button of elements.providerButtons) {
    button.classList.toggle("selected", button.dataset.provider === state.provider);
  }
}

function renderControls() {
  const plan = state.planResult?.plan;
  const canExecute = Boolean(
    state.planResult?.targetPoint &&
      plan?.intent === "move_object" &&
      plan.safety.allowed &&
      !state.isExecuting
  );

  elements.planButton.disabled = state.isPlanning || state.isExecuting;
  elements.executeButton.disabled = !canExecute;
  elements.planButton.querySelector("span:last-child").textContent = state.isPlanning ? "Planning" : "Plan";

  elements.providerStatus.textContent = `CPU ${labelForProvider(state.provider)}`;

  if (plan?.safety.allowed) {
    elements.safetyStatus.textContent = "OK Safe plan";
    elements.safetyStatus.className = "status-pill ok";
  } else if (plan) {
    elements.safetyStatus.textContent = "WARN Blocked";
    elements.safetyStatus.className = "status-pill warn";
  } else {
    elements.safetyStatus.textContent = "SAFE Awaiting plan";
    elements.safetyStatus.className = "status-pill";
  }
}

function renderScene() {
  const result = state.planResult;
  const plan = result?.plan;
  const plannedObject = plan?.objectId
    ? state.objects.find((object) => object.id === plan.objectId)
    : null;

  elements.tabletop.innerHTML = `
    <div class="grid-lines"></div>
    <div class="safe-zone">safe workspace</div>
  `;

  if (result?.targetPoint) {
    elements.tabletop.append(createTarget(result.targetPoint));
  }

  if (plannedObject && result?.targetPoint) {
    elements.tabletop.append(createPath(plannedObject, result.targetPoint));
  }

  for (const object of state.objects) {
    elements.tabletop.append(createObjectNode(object));
  }

  elements.tabletop.append(createRobotNode());
}

function renderSafety() {
  const result = state.planResult;
  const plan = result?.plan;

  if (!plan) {
    elements.safetyBlock.innerHTML = `<p class="muted">Safety checks appear here after planning.</p>`;
    return;
  }

  const checks = [...(plan.safety.checks ?? []), ...(result.warnings ?? [])];
  elements.safetyBlock.innerHTML = `
    <div class="safety-block">
      <div class="safety-banner ${plan.safety.allowed ? "ok" : "warn"}">
        <span aria-hidden="true">${plan.safety.allowed ? "OK" : "!!"}</span>
        <span>${escapeHtml(plan.safety.reason)}</span>
      </div>
      <div class="tag-row">
        <span class="mode-tag">${escapeHtml(result.mode)}</span>
        ${result.model ? `<span class="mode-tag">${escapeHtml(result.model)}</span>` : ""}
      </div>
      ${renderMetrics(result.metrics)}
      <ul>
        ${checks
          .map(
            (check) =>
              `<li class="${(result.warnings ?? []).includes(check) ? "warning" : ""}">${escapeHtml(check)}</li>`
          )
          .join("")}
      </ul>
    </div>
  `;
}

function renderSteps() {
  const steps = state.planResult?.plan?.steps ?? ["Submit a command to generate robot steps."];

  elements.stepList.innerHTML = steps
    .map((step, index) => {
      const className =
        index < state.activeStep ? "done" : index === state.activeStep ? "current" : "";
      return `<li class="${className}">${escapeHtml(step)}</li>`;
    })
    .join("");
}

function renderJson() {
  elements.jsonOutput.textContent = JSON.stringify(
    state.planResult?.plan ?? {
      intent: "waiting",
      command: "natural language in, safe plan out"
    },
    null,
    2
  );
}

function renderLog() {
  elements.consoleLog.innerHTML = state.log
    .map((entry) => `<span class="${entry.tone}">${escapeHtml(entry.label)}</span>`)
    .join("");
}

function createObjectNode(object) {
  const node = document.createElement("div");
  node.className = `scene-object ${object.kind} ${state.robot.gripping === object.id ? "gripped" : ""}`;
  node.title = object.label;
  node.style.setProperty("--x", object.x);
  node.style.setProperty("--y", object.y);
  node.style.setProperty("--color", object.color);
  node.innerHTML = `
    <span class="object-label">${escapeHtml(object.label)}</span>
    <span class="object-shape"></span>
  `;
  return node;
}

function createRobotNode() {
  const node = document.createElement("div");
  node.className = "robot-arm";
  node.title = "Robot gripper";
  node.style.setProperty("--x", state.robot.x);
  node.style.setProperty("--y", state.robot.y);
  node.innerHTML = `
    <span class="arm-shadow"></span>
    <span class="arm-body">BOT</span>
  `;
  return node;
}

function createTarget(point) {
  const node = document.createElement("div");
  node.className = "target-marker";
  node.title = "Planned destination";
  node.style.setProperty("--x", point.x);
  node.style.setProperty("--y", point.y);
  return node;
}

function createPath(object, target) {
  const wrapper = document.createElement("div");
  wrapper.className = "path-wrapper";
  wrapper.innerHTML = `
    <svg class="path-overlay" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline
        points="${state.robot.x},${state.robot.y} ${object.x},${object.y} ${target.x},${target.y}"
        fill="none"
        stroke="currentColor"
        stroke-dasharray="2 2"
        stroke-width="0.8"
        vector-effect="non-scaling-stroke"
      ></polyline>
    </svg>
  `;
  return wrapper.firstElementChild;
}

function addLog(label, tone) {
  state.log = [{ label, tone }, ...state.log].slice(0, 6);
}

function labelForProvider(provider) {
  return {
    cerebras: "Gemma 4",
    mock: "Mock"
  }[provider];
}

function renderMetrics(metrics) {
  if (!metrics) {
    return "";
  }

  const timeInfo = metrics.time_info ?? {};
  const usage = metrics.usage ?? metrics.usage_info ?? {};
  const rows = [
    ["Request", formatMs(metrics.request_ms)],
    ["TTFT", formatMs(timeInfo.time_to_first_token ?? timeInfo.ttft)],
    ["TPOT", formatMs(timeInfo.time_per_output_token ?? timeInfo.tpot)],
    ["Tok/s", formatNumber(timeInfo.output_tokens_per_second ?? timeInfo.tokens_per_second)],
    ["Tokens", formatNumber(usage.total_tokens)]
  ].filter(([, value]) => value);

  if (!rows.length) {
    return "";
  }

  return `
    <div class="metric-grid">
      ${rows.map(([label, value]) => `<span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>`).join("")}
    </div>
  `;
}

function formatMs(value) {
  if (!Number.isFinite(Number(value))) {
    return "";
  }

  const number = Number(value);
  return number < 10 ? `${number.toFixed(2)} ms` : `${Math.round(number)} ms`;
}

function formatNumber(value) {
  if (!Number.isFinite(Number(value))) {
    return "";
  }

  return Number(value).toLocaleString();
}

function pause(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function lerp(start, end, progress) {
  return start + (end - start) * progress;
}

function easeInOut(progress) {
  return progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalize(value) {
  return String(value || "").toLowerCase();
}

function taskCategory(task, text) {
  const value = `${task || ""} ${text || ""}`.toLowerCase();

  if (/debug|bug|error|exception|crash|stack trace|fix|perbaiki|kesalahan/.test(value)) {
    return "debug";
  }

  if (/code|coding|program|develop|implement|refactor|function|class|api|android|kotlin|javascript|python|pemrograman|kode/.test(value)) {
    return "coding";
  }

  if (/analys|analisis|reason|research|compare|evaluate|architecture|design|explain|riset|perbandingan|evaluasi/.test(value)) {
    return "analysis";
  }

  return "general";
}

function modelEnabled(model, providers) {
  if (model.enabled === false) return false;

  if (model.status === "disabled" || model.status === "inactive") {
    return false;
  }

  const provider = providers.find(item => item.id === model.providerID);

  if (provider?.activation === "disabled") return false;
  if (provider?.enabled === false) return false;

  return true;
}

function variantNames(model) {
  const variants = model.variants;

  if (Array.isArray(variants)) {
    return variants
      .map(item => typeof item === "string" ? item : item?.id || item?.name)
      .filter(Boolean);
  }

  if (variants && typeof variants === "object") {
    return Object.keys(variants);
  }

  return [];
}

function modelInputs(model) {
  const input = model.capabilities?.input;

  if (Array.isArray(input)) {
    return input.map(value => normalize(value));
  }

  if (input && typeof input === "object") {
    return Object.entries(input)
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => normalize(name));
  }

  return ["text"];
}

function requiredInputsFromFiles(files = []) {
  const required = new Set(["text"]);

  for (const file of files) {
    const mime = normalize(file?.mime || file?.mimeType || file?.type);
    const name = normalize(file?.name || file?.filename);

    if (mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|heic|avif)$/.test(name)) {
      required.add("image");
    } else if (mime.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/.test(name)) {
      required.add("audio");
    } else if (mime.startsWith("video/") || /\.(mp4|mov|webm|mkv|avi|m4v)$/.test(name)) {
      required.add("video");
    }
  }

  return [...required];
}

function supportsInputs(model, requiredInputs) {
  const supported = modelInputs(model);
  return requiredInputs.every(input => supported.includes(input));
}

export function validateCustomModel(catalog, selection) {
  if (!selection?.id || !selection?.providerID) {
    throw new Error("MODEL_SELECTION_REQUIRED");
  }

  const model = catalog.models.find(item =>
    item.id === selection.id &&
    item.providerID === selection.providerID &&
    modelEnabled(item, catalog.providers)
  );

  if (!model) {
    throw new Error("MODEL_NOT_AVAILABLE");
  }

  if (selection.variant) {
    const variants = variantNames(model);

    if (!variants.includes(selection.variant)) {
      throw new Error("MODEL_VARIANT_NOT_AVAILABLE");
    }
  }

  return {
    id: model.id,
    providerID: model.providerID,
    ...(selection.variant ? { variant: selection.variant } : {})
  };
}

function modelScore(model, category, defaultModel, requiredInputs) {
  const name = normalize(
    `${model.name || ""} ${model.id || ""} ${model.family || ""}`
  );

  const capabilities = model.capabilities || {};
  const context = Number(model.limit?.context || 0);
  let score = 0;

  if (capabilities.tools === true) {
    score += 15;
  }

  if (category === "coding") {
    if (/flint|coder|coding|deepseek/.test(name)) score += 40;
    if (/seaglass|tidepool/.test(name)) score += 20;
    if (context >= 200000) score += 5;
  } else if (category === "debug") {
    if (/deepseek/.test(name)) score += 40;
    if (/flint|coder|reason/.test(name)) score += 35;
    if (/seaglass|tidepool/.test(name)) score += 15;
    if (context >= 200000) score += 5;
  } else if (category === "analysis") {
    if (/seaglass|tidepool/.test(name)) score += 35;
    if (/nemotron.*super|big|reason/.test(name)) score += 30;
    if (context >= 500000) score += 10;
    else if (context >= 200000) score += 5;
  } else {
    if (/mimo/.test(name)) score += 35;
    if (/hy4|flash/.test(name)) score += 25;
    if (/tidepool|seaglass/.test(name)) score += 20;
  }

  if (requiredInputs.includes("image")) {
    if (/nemotron.*super/.test(name)) score += 40;
    else if (/deepseek/.test(name)) score += 30;
    else if (/hy4/.test(name)) score += 25;
  }

  if (requiredInputs.includes("audio")) {
    if (/mimo/.test(name)) score += 50;
  }

  if (requiredInputs.includes("video")) {
    if (/mimo/.test(name)) score += 50;
  }

  if (
    defaultModel?.id === model.id &&
    defaultModel?.providerID === model.providerID
  ) {
    score += 3;
  }

  return score;
}

export function recommendModel(catalog, task, text, files = []) {
  const category = taskCategory(task, text);
  const requiredInputs = requiredInputsFromFiles(files);

  const candidates = catalog.models
    .filter(model => modelEnabled(model, catalog.providers))
    .filter(model => supportsInputs(model, requiredInputs))
    .map((model, index) => ({
      model,
      index,
      score: modelScore(
        model,
        category,
        catalog.defaultModel,
        requiredInputs
      )
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  if (!candidates.length) {
    throw new Error(
      `NO_COMPATIBLE_MODEL: Tidak ada model aktif yang mendukung input ${requiredInputs.join(", ")}`
    );
  }

  const selected = candidates[0].model;

  return {
    model: {
      id: selected.id,
      providerID: selected.providerID
    },
    recommendation: {
      category,
      requiredInputs,
      supportedInputs: modelInputs(selected),
      reason:
        `Dipilih berdasarkan kategori tugas, metadata kemampuan model, ` +
        `dukungan input (${requiredInputs.join(", ")}), dan batas konteks. ` +
        `Peringkat ini merupakan heuristik, bukan hasil benchmark.`
    }
  };
}

export function resolveModelSelection(catalog, options = {}) {
  if (options.mode === "custom") {
    return {
      model: validateCustomModel(catalog, options.model),
      mode: "custom"
    };
  }

  const result = recommendModel(
    catalog,
    options.task,
    options.text,
    options.files || options.attachments || []
  );

  return {
    ...result,
    mode: "recommend"
  };
}

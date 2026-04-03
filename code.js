
figma.showUI(__html__, { width: 360, height: 520 });

let lastAudit = null;
const focusIndexByKey = {};

function isGenericName(name) {
  if (!name) return true;
  return /^(Frame|Group|Rectangle|Vector|Line|Ellipse|Polygon|Star|Text|Image)\s?\d*$/i.test(
    name.trim()
  );
}

function trimOneLine(s, maxLen) {
  const str = String(s || "").replace(/\s+/g, " ").trim();
  if (!str) return "";
  if (str.length <= maxLen) return str;
  return str.slice(0, Math.max(0, maxLen - 1)) + "…";
}

function nodeHasImageFill(node) {
  const fills = node && "fills" in node ? node.fills : null;
  if (!fills || fills === figma.mixed) return false;
  if (!Array.isArray(fills)) return false;
  return fills.some((f) => f && f.type === "IMAGE");
}

function isIconLike(node) {
  // Heuristic: small-ish vector-like nodes that are often used as icons.
  return (
    (node.type === "VECTOR" ||
      node.type === "BOOLEAN_OPERATION" ||
      node.type === "STAR" ||
      node.type === "POLYGON" ||
      node.type === "ELLIPSE") &&
    typeof node.width === "number" &&
    typeof node.height === "number" &&
    node.width <= 32 &&
    node.height <= 32
  );
}

function suggestLayerName(node) {
  if (!node) return "Layer";
  if (!isGenericName(node.name)) return node.name;

  if (node.type === "TEXT") {
    const preview = typeof node.characters === "string" ? trimOneLine(node.characters, 24) : "";
    return preview ? `Text: ${preview}` : "Text";
  }
  if (nodeHasImageFill(node)) return "Image";

  switch (node.type) {
    case "COMPONENT":
      return "Component";
    case "INSTANCE":
      return "Component instance";
    case "FRAME":
      return "Container";
    case "GROUP":
      return "Group";
    case "RECTANGLE":
      return "Shape";
    case "VECTOR":
    case "BOOLEAN_OPERATION":
    case "STAR":
    case "POLYGON":
    case "ELLIPSE":
      return "Icon";
    case "LINE":
      return "Divider";
    default:
      return "Layer";
  }
}

function focusNodeById(nodeId) {
  if (!nodeId) return false;
  const node = figma.getNodeById(nodeId);
  if (!node) return false;
  // Some node types can't be selected; most visible nodes can.
  try {
    figma.currentPage.selection = [node];
    figma.viewport.scrollAndZoomIntoView([node]);
    return true;
  } catch (e) {
    return false;
  }
}

function auditPage(page) {
  const results = {
    pageName: page.name,
    topLevelComponents: 0,
    framesWithoutAutoLayout: 0,
    unnamedLayers: 0,
    totalLayers: 0,
    suggestions: [],
    instances: {
      topLevelComponents: [],
      framesWithoutAutoLayout: [],
      unnamedLayers: []
    },
    unnamedLayerExamples: [],
    accessibility: {
      smallTextNodes: 0,
      iconOnlyUnlabeled: 0,
      smallTapTargets: 0,
      imageNodesGenericName: 0,
      suggestions: []
    }
  };

  const nodes = page.findAll();

  nodes.forEach(node => {
    results.totalLayers++;

    // Components vs variants:
    // - A combined variants group is a COMPONENT_SET (count as 1)
    // - Individual variants inside that set are COMPONENT nodes (do NOT count each variant)
    if (node.type === "COMPONENT_SET") {
      results.topLevelComponents++;
      results.instances.topLevelComponents.push(node.id);
    } else if (node.type === "COMPONENT") {
      const parent = node.parent;
      const isVariantInsideSet = parent && parent.type === "COMPONENT_SET";
      if (!isVariantInsideSet) {
        results.topLevelComponents++;
        results.instances.topLevelComponents.push(node.id);
      }
    }

    if ("layoutMode" in node && node.layoutMode === "NONE") {
      if (node.type === "FRAME" || node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
        results.framesWithoutAutoLayout++;
        results.instances.framesWithoutAutoLayout.push(node.id);
      }
    }

    if (isGenericName(node.name)) {
      results.unnamedLayers++;
      results.instances.unnamedLayers.push(node.id);
      if (results.unnamedLayerExamples.length < 10) {
        results.unnamedLayerExamples.push({
          id: node.id,
          type: node.type,
          currentName: node.name || "",
          suggestedName: suggestLayerName(node)
        });
      }
    }

    // --- Accessibility heuristics ---
    if (node.type === "TEXT") {
      const fontSize = node.fontSize;
      if (typeof fontSize === "number" && fontSize < 12) {
        results.accessibility.smallTextNodes++;
      }
    }

    // Tap targets: flag small interactive-ish nodes
    if (
      (node.type === "COMPONENT" || node.type === "INSTANCE" || node.type === "FRAME") &&
      typeof node.width === "number" &&
      typeof node.height === "number" &&
      node.width > 0 &&
      node.height > 0
    ) {
      const isLikelyInteractive =
        /button|btn|cta|tap|click|toggle|switch|checkbox|radio|input|field|link/i.test(node.name || "");
      if (isLikelyInteractive && (node.width < 44 || node.height < 44)) {
        results.accessibility.smallTapTargets++;
      }
    }

    // Icon-only unlabeled candidates (common a11y issue in handoff)
    if (isIconLike(node) && isGenericName(node.name)) {
      results.accessibility.iconOnlyUnlabeled++;
    }

    // Image nodes with generic names -> likely missing meaningful "alt" equivalent in specs
    if (nodeHasImageFill(node) && isGenericName(node.name)) {
      results.accessibility.imageNodesGenericName++;
    }
  });

  if (results.topLevelComponents === 0) {
    results.suggestions.push("No main component found on this page.");
  }
  if (results.topLevelComponents > 1) {
    results.suggestions.push("Multiple components detected. Keep exactly ONE main component per page.");
  }
  if (results.framesWithoutAutoLayout > 0) {
    results.suggestions.push("Frames without Auto Layout found. AI tools rely heavily on Auto Layout.");
  }
  if (results.unnamedLayers > results.totalLayers * 0.3) {
    results.suggestions.push("More than 30% layers have generic names. Rename layers semantically.");
  }

  if (results.accessibility.smallTextNodes > 0) {
    results.accessibility.suggestions.push(
      "Some text is under 12px. For readability/accessibility, prefer 12–14px+ for body text (and ensure adequate contrast)."
    );
  }
  if (results.accessibility.iconOnlyUnlabeled > 0) {
    results.accessibility.suggestions.push(
      "Icon-only elements with generic names detected. Name icons by intent (e.g., “Search icon”, “Close button”) so handoff/devs can map to accessible labels."
    );
  }
  if (results.accessibility.smallTapTargets > 0) {
    results.accessibility.suggestions.push(
      "Some likely interactive elements look smaller than 44×44. Consider increasing touch targets for mobile accessibility."
    );
  }
  if (results.accessibility.imageNodesGenericName > 0) {
    results.accessibility.suggestions.push(
      "Images with generic names detected. Rename images to describe content/purpose to support accessibility documentation and AI/dev handoff."
    );
  }

  return results;
}

figma.ui.onmessage = msg => {
  if (msg.type === "scan-page") {
    figma.ui.postMessage({ type: "scanning" });
    try {
      const res = auditPage(figma.currentPage);
      lastAudit = res;
      figma.ui.postMessage({ type: "result", data: res });
    } catch (e) {
      figma.ui.postMessage({
        type: "error",
        message: e && e.message ? e.message : String(e)
      });
    }
  }

  if (msg.type === "focus-next") {
    const key = msg.key;
    const list = lastAudit && lastAudit.instances ? lastAudit.instances[key] : null;
    if (!key || !list || list.length === 0) {
      figma.notify("No matching instances found for this metric.");
      return;
    }
    const idx = (focusIndexByKey[key] || 0) % list.length;
    const ok = focusNodeById(list[idx]);
    focusIndexByKey[key] = idx + 1;
    if (!ok) figma.notify("Could not focus this node (it may be hidden or not selectable).");
  }

  if (msg.type === "focus-node") {
    const ok = focusNodeById(msg.id);
    if (!ok) figma.notify("Could not focus this node (it may be deleted/hidden).");
  }

  if (msg.type === "get-unnamed-layers") {
    const list =
      lastAudit && lastAudit.instances && Array.isArray(lastAudit.instances.unnamedLayers)
        ? lastAudit.instances.unnamedLayers
        : [];

    const total = list.length;
    const limit = typeof msg.limit === "number" && msg.limit > 0 ? Math.min(msg.limit, 200) : 50;
    const offset = typeof msg.offset === "number" && msg.offset >= 0 ? msg.offset : 0;
    const ids = list.slice(offset, offset + limit);

    const items = ids.map((id) => {
      const node = figma.getNodeById(id);
      if (!node) {
        return { id: id, type: "UNKNOWN", currentName: "", suggestedName: "Layer", missing: true };
      }
      return {
        id: node.id,
        type: node.type,
        currentName: node.name || "",
        suggestedName: suggestLayerName(node),
        missing: false
      };
    });

    figma.ui.postMessage({
      type: "unnamed-layers",
      data: { total: total, offset: offset, limit: limit, items: items }
    });
  }

  if (msg.type === "rename-node") {
    const id = msg.id;
    const newName = typeof msg.name === "string" ? msg.name.trim() : "";
    if (!id) {
      figma.ui.postMessage({ type: "rename-result", id: id, ok: false, message: "Missing node id." });
      return;
    }
    if (!newName) {
      figma.ui.postMessage({ type: "rename-result", id: id, ok: false, message: "Name cannot be empty." });
      return;
    }
    const node = figma.getNodeById(id);
    if (!node) {
      figma.ui.postMessage({ type: "rename-result", id: id, ok: false, message: "Node not found (maybe deleted)." });
      return;
    }
    try {
      node.name = newName;
      figma.ui.postMessage({ type: "rename-result", id: id, ok: true, name: newName });
    } catch (e) {
      figma.ui.postMessage({
        type: "rename-result",
        id: id,
        ok: false,
        message: e && e.message ? e.message : String(e)
      });
    }
  }
};

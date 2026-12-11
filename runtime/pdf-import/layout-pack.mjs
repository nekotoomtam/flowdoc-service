import {randomUUID} from 'node:crypto';

const review = (reason, issues) => ({status:'review',reasons:[reason],...(issues && {issues})});

function updateFragment(fragment, styleIds, globalKeys, areaIds) {
  for (const node of Object.values(fragment.nodes)) {
    if (node.type === 'text-block') {
      node.props.textStyleId = styleIds.get(node.props.textStyleId);
      for (const child of node.children) {
        if (child.type === 'field-ref' && child.scope === 'global') child.key = globalKeys.get(child.key);
      }
    }
    if (node.type === 'image' && node.props.source?.scope === 'global') {
      node.props.source.key = globalKeys.get(node.props.source.key);
    }
    if (node.type === 'area') node.props.areaId = areaIds.get(node.props.areaId);
  }
}

/** Assemble independently compiled pages in source order. Each source page owns its data and frame. */
export function packLayoutDrafts(candidates, core) {
  if (!candidates.length) return review('No pages are available to assemble.');
  const failed = candidates.find(candidate => candidate.status !== 'preview');
  if (failed) return failed;
  if (candidates.length === 1) return candidates[0];

  const first = candidates[0].draft.definition;
  const definition = {...first, book:{...first.book}, sections:[], pageLayouts:{}, styles:{},
    globalSchema:{type:'object',fields:{}}, areaFormats:{}, examples:[]};
  const sampleRequest = {docKey:definition.docKey,version:definition.version,data:{},sections:[]};
  const assetBindings = {}, assetCopies = [], pages = [];
  const layoutKeys = new Map(), styleKeys = new Map(), assets = new Map(), sourcePages = new Set();

  for (const [index,candidate] of candidates.entries()) {
    const page = structuredClone(candidate.draft);
    const {definition:source,sampleRequest:sample} = page;
    const [section] = source.sections, [instance] = sample.sections;
    // composePlannedPage retains the original page number in the sample instance key.
    const pageNumber = Number(/^source-page-(\d+)$/.exec(instance?.instanceKey)?.[1]);
    if (source.nodeModelVersion !== 20 || source.schemaVersion !== definition.schemaVersion ||
        source.version !== definition.version || source.book.contentSlot !== definition.book.contentSlot ||
        source.sections.length !== 1 || sample.sections.length !== 1 || section.source.kind !== 'authored' ||
        instance.sectionKey !== section.sectionKey || !Number.isSafeInteger(pageNumber) || pageNumber < 1 || sourcePages.has(pageNumber)) {
      return review('The prepared pages cannot be combined into one editable draft.');
    }
    sourcePages.add(pageNumber);
    const prefix = 'page'+(index+1);
    const styleIds = new Map(), areaIds = new Map(), globalKeys = new Map();

    const layout = source.pageLayouts[section.pageLayoutId ?? source.book.defaultPageLayoutId];
    const layoutSignature = JSON.stringify(layout);
    if (!layoutKeys.has(layoutSignature)) {
      layoutKeys.set(layoutSignature,prefix);
      definition.pageLayouts[prefix] = layout;
    }
    section.pageLayoutId = layoutKeys.get(layoutSignature);
    if (index === 0) definition.book.defaultPageLayoutId = section.pageLayoutId;

    for (const [key,style] of Object.entries(source.styles)) {
      const signature = JSON.stringify(style);
      if (!styleKeys.has(signature)) {
        const next = 's'+(styleKeys.size+1);
        definition.styles[next] = style;
        styleKeys.set(signature,next);
      }
      styleIds.set(key,styleKeys.get(signature));
    }

    if (Object.keys(source.globalSchema.fields).length !== candidate.assetCopies.length ||
        Object.keys(sample.data).length !== candidate.assetCopies.length) {
      return review('The prepared pages reference an unsupported global field.');
    }
    for (const copy of candidate.assetCopies) {
      const field = source.globalSchema.fields[copy.key];
      if (field?.type !== 'image' || !page.assetBindings[copy.key] || sample.data[copy.key] !== page.assetBindings[copy.key]) {
        return review('A prepared page image has no consistent input binding.');
      }
      const signature = JSON.stringify([copy.sourceFile,copy.paintedWidthPt,copy.paintedHeightPt]);
      if (!assets.has(signature)) {
        const key = 'asset'+(assets.size+1);
        const marker = randomUUID();
        assetCopies.push({...copy,key});
        assetBindings[key] = marker;
        sampleRequest.data[key] = marker;
        definition.globalSchema.fields[key] = field;
        assets.set(signature,key);
      }
      globalKeys.set(copy.key,assets.get(signature));
    }

    for (const field of Object.values(section.inputSchema.fields)) {
      if (field.type !== 'area') continue;
      const next = prefix+'-'+field.areaId;
      areaIds.set(field.areaId,next);
      field.areaId = next;
    }
    for (const [key,format] of Object.entries(source.areaFormats ?? {})) {
      format.ownerAreaId = areaIds.get(format.ownerAreaId);
      updateFragment(format.fragment,styleIds,globalKeys,areaIds);
      definition.areaFormats[prefix+'-'+key] = format;
    }
    updateFragment(section.source.fragment,styleIds,globalKeys,areaIds);
    for (const band of [section.header,section.footer].filter(Boolean)) {
      band.baseTextStyleId = styleIds.get(band.baseTextStyleId);
      updateFragment(band.fragment,styleIds,globalKeys,areaIds);
    }

    section.id = randomUUID();
    section.sectionKey = 'sourcePage-'+pageNumber;
    section.label += ' '+pageNumber;
    instance.sectionKey = section.sectionKey;
    definition.sections.push(section);
    sampleRequest.sections.push(instance);
    pages.push({...candidate.proof,sourcePageNumber:pageNumber,sectionDefinitionId:section.id,
      endingAreaId:areaIds.get(candidate.proof.endingAreaId)});
  }

  const template = core.validateTemplate(definition);
  if (!template.ok) return review('Core rejected the combined draft.',template.issues);
  const prepared = core.prepareGeneration(template.value,sampleRequest);
  if (!prepared.ok) return review('Core rejected the combined sample.',prepared.issues);
  const document = core.composeDocument(template.value,prepared.value);
  if (!document.ok) return review('Core rejected the combined composition.',document.issues);
  const limitations = [...new Set(candidates.flatMap(candidate => candidate.draft.limitations))];
  return {status:'preview',draft:{definition,sampleRequest,assetBindings,limitations},assetCopies,proof:{pages}};
}

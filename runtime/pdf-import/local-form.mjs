import {randomUUID} from 'node:crypto';

const assetKey = /^asset[1-9]\d*$/;
const containerId = /^[A-Z]{3}[UJZ]\d{7}$/;
const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/gu,' ').trim();

function textIn(lines, [left, top, right, bottom]) {
  return lines.filter(({boxPt:[x,y,,endY]}) => {
    const center = (y+endY)/2;
    return left <= x && x < right && top <= center && center < bottom;
  }).sort((a,b) => (a.boxPt[1]+a.boxPt[3])-(b.boxPt[1]+b.boxPt[3]) || a.boxPt[0]-b.boxPt[0]);
}

function hasLabel(page, {text, boxPt}) {
  const expected = normalized(text);
  return textIn(page.lines,boxPt).some(line => {
    const value = normalized(line.text);
    return value === expected || value.startsWith(expected+' ');
  });
}

function matchingGeometry(layout, fingerprint) {
  const [width,height] = layout.sizePt;
  const [targetWidth,targetHeight] = fingerprint.sizePt;
  const sx = targetWidth/width, sy = targetHeight/height;
  if (Math.abs(sx-1) > .015 || Math.abs(sy-1) > .015) return false;
  const horizontal = fingerprint.horizontal.every(([left,y,right]) => layout.horizontal.some(([start,axis,end]) =>
    Math.abs(axis*sy-y) <= 3 && start*sx <= left+7 && end*sx >= right-7));
  const vertical = fingerprint.vertical.every(([x,top,bottom]) => layout.vertical.some(([axis,start,end]) =>
    Math.abs(axis*sx-x) <= 3 && start*sy <= top+7 && end*sy >= bottom-7));
  if (!horizontal || !vertical) return false;
  const top = Math.max(...fingerprint.vertical.map(line=>line[1]));
  const bottom = Math.min(...fingerprint.vertical.map(line=>line[2]));
  return top >= bottom || layout.vertical.every(([axis,start,end]) =>
    start*sy > top+7 || end*sy < bottom-7 || fingerprint.vertical.some(([x]) => Math.abs(axis*sx-x) <= 3));
}

export function matchScannedForm(prepared, catalog) {
  if (catalog?.version !== 1 || !Array.isArray(catalog.forms) || !catalog.forms.length)
    throw Error('Invalid local form catalog');
  const scan = prepared.evidence.scanLayouts;
  if (!scan || scan.unreadPages.length || scan.groups.length !== 1)
    return {status:'unmatched', reason:'one-complete-scanned-layout-required'};
  const [layout] = scan.groups;
  const byPage = new Map(scan.occurrences.map(page => [page.originalPage,page]));
  const pages = prepared.selectedPages.map(page => byPage.get(page));
  if (!pages.length || byPage.size !== pages.length || scan.occurrences.length !== pages.length ||
      new Set(prepared.selectedPages).size !== pages.length ||
      pages.some(page => page?.layoutId !== layout.layoutId || !layout.sourcePages.includes(page.originalPage)))
    return {status:'unmatched', reason:'incomplete-or-mixed-layout'};
  const forms = catalog.forms.filter(({fingerprint}) =>
    matchingGeometry(layout,fingerprint) && pages.every(page => fingerprint.labels.every(label => hasLabel(page,label))));
  if (forms.length > 1) return {status:'ambiguous', candidates:forms.map(form => form.id)};
  if (!forms.length) return {status:'unmatched', reason:'no-registered-geometry-and-labels-match'};
  if (forms[0].binding.type === 'delivery-order' && pages.some(page => page.pageCounter?.current !== 1 || page.pageCounter?.total !== 1))
    return {status:'unmatched', reason:'one-page-per-record-required'};
  return {status:'matched', form:forms[0], pages};
}

function textRows(page, box) {
  const groups = [];
  for (const line of textIn(page.lines,box)) {
    const center = (line.boxPt[1]+line.boxPt[3])/2;
    if (groups.length && center-groups.at(-1).center <= 2) groups.at(-1).lines.push(line);
    else groups.push({center,lines:[line]});
  }
  return groups.map(({lines}) => ({lines, text:lines.sort((a,b) => a.boxPt[0]-b.boxPt[0]).map(line => line.text.trim()).join(' ')}));
}

function cargoText(rows, sourcePage, boxPt, reviewRegions) {
  const say = /^SAY\b\s*:?\s*/i;
  const split = rows.findIndex(row => say.test(row.text));
  const join = items => items.map(row => row.text).join('\n').trim();
  if (split >= 0) {
    const words = join(rows.slice(split)).replace(say,'').replace(/^:\s*/,'');
    if (words) return {description:join(rows.slice(0,split)), quantityInWords:words};
  }
  // Retain readable cargo text. When the amount is obscured, report the measured
  // region for review instead of inserting a guessed amount into the draft.
  const damaged = rows.findIndex((row,i) => i>0 && /\b(HUNDRED|THOUSAND)\b/i.test(row.text) &&
    row.lines.some(line => line.lowConfidenceWords?.length));
  const suspect = damaged >= 0 ? rows[damaged].lines.find(line => line.lowConfidenceWords?.length) : undefined;
  reviewRegions.push({sourcePage,field:'cargo.quantityInWords',status:'needs-review',
    reason:'amount-in-words-unreadable',boxPt:suspect?.boxPt??boxPt,
    ...(suspect ? {rawOcr:join(rows.slice(damaged)),lowConfidenceWords:suspect.lowConfidenceWords} : {})});
  return {description:join(rows.slice(0,damaged >= 0 ? damaged : split >= 0 ? split : rows.length)), quantityInWords:''};
}

function imageMarker(page, role, assets, assetBindings) {
  const matches = page.graphics?.filter(image => image.role === role) ?? [];
  if (matches.length !== 1 || !Object.hasOwn(assets,matches[0].prepared_asset_key))
    throw Error(`Missing unique ${role} asset on source page ${page.originalPage}`);
  const key = matches[0].prepared_asset_key;
  return assetBindings[key] = assets[key];
}

export function bindScannedForm({form,pages}, preparedAssets) {
  const binding = form.binding;
  if (binding.type !== 'delivery-order') throw Error('Unsupported local form binding');
  if (!Array.isArray(preparedAssets) || preparedAssets.some(key => typeof key !== 'string' || !assetKey.test(key)))
    throw Error('Invalid prepared asset list');
  const templateId = randomUUID(), docKey = 'pdf-import-'+templateId;
  const assets = Object.fromEntries(preparedAssets.map(key => [key, randomUUID()]));
  const identity = {templateId,docKey,assets};
  const definition = {...form.definition,templateId,docKey};
  const [section] = definition.sections;
  const assetBindings = {}, reviewRegions = [];
  const sections = pages.map(page => {
    const text = box => textRows(page,box).map(row => row.text).join('\n').trim();
    const header = Object.fromEntries(Object.entries(binding.headerFields).map(([key, box]) => [key,text(box)]));
    header.billOfLading = header.billOfLading.replace(/\s+/g,'');
    if (!/^[A-Z0-9][A-Z0-9/-]+$/i.test(header.billOfLading)) throw Error(`Unclear B/L on source page ${page.originalPage}`);
    const cargo = binding.cargoFields;
    const [packageCount, packageUnit, ...extra] = text(cargo.quantityAndUnit).split('\n');
    if (!/^\d[\d,.]*$/.test(packageCount) || !packageUnit || extra.length)
      throw Error(`Unclear package count or unit on source page ${page.originalPage}`);
    const marks = text(cargo.marksAndContainers).split('\n');
    const containers = marks.filter(value => containerId.test(value)).map(number => ({number}));
    const {description,quantityInWords} = cargoText(textRows(page,cargo.cargoDescriptionAndWords),
      page.originalPage,cargo.cargoDescriptionAndWords,reviewRegions);
    return {sectionKey:section.sectionKey,instanceKey:'page_'+page.originalPage,
      header:{...header,logo:imageMarker(page,'logo',assets,assetBindings)},
      data:{[binding.areaKey]:[
        {format:binding.detailFormat,data:{marks:marks.filter(value => !containerId.test(value)).join('\n'),containers,
          packageCount,packageUnit,description,grossWeightKg:text(cargo.grossWeightKg),measurementCbm:text(cargo.measurementCbm)}},
        {format:binding.summaryFormat,data:{quantityInWords}},
      ]},
      footer:{signature:imageMarker(page,'signature',assets,assetBindings)},
    };
  });
  return {identity, reviewRegions, draft:{definition,sampleRequest:{docKey,data:{},sections},assetBindings,
    limitations:reviewRegions.length ? ['Some source text requires review. See the local import review regions.'] : []}};
}

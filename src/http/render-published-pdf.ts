import type {Pool} from 'pg';
import {composeDocument,prepareGeneration} from '@flowdoc/core';
import {loadTemplate} from '../templates/registry.js';
import {readReferences,verifyReferences} from '../fonts/retention.js';
import {resolveFontReadiness} from '../fonts/readiness.js';
import {imageNodes} from '../images/nodes.js';
import {renderDocumentJob} from '../jobs/render.js';

import {createFontPreflightGate,type FontPreflightGate} from '../fonts/preflight-gate.js';
import {transaction} from '../db/connection.js';
import {fontRoot} from '../fonts/snapshot.js';
import type {DocumentJobRenderer} from '../jobs/render.js';

export type PublishedPdfDependencies={render:DocumentJobRenderer;preflight:FontPreflightGate};

export function createPublishedPdfRenderer(deps?:DocumentJobRenderer|PublishedPdfDependencies){
 const render=typeof deps==='function'?deps:deps?.render??renderDocumentJob;
 const preflight=typeof deps==='object'?deps.preflight:createFontPreflightGate(undefined,render);
 return async function renderPublishedPdf(pool:Pool,docKey:string,version:number,body:Record<string,unknown>,signal?:AbortSignal){
  const selected=await loadTemplate(pool,docKey,version);
  if(!selected.ok) return {error:'RENDER_UNAVAILABLE',status:503} as const;
  const {template,versionId}=selected.value;
  const input={data:body.data??{},sections:body.sections,docKey,version};
  const prepared=prepareGeneration(template,input);
  if(!prepared.ok)return {error:'INVALID_DOCUMENT_DATA',status:422} as const;
  const document=composeDocument(template,prepared.value);
  if(!document.ok)return {error:'INVALID_DOCUMENT_DATA',status:422} as const;
  if(imageNodes(document.value).some(node=>node.props.resourceId))return {error:'IMAGE_UPLOAD_REQUIRED',status:422} as const;
  const refs=await readReferences(pool,template.definition.templateId,0,versionId);
  verifyReferences(template.definition,template.fingerprint,refs);
  const {snapshot}=await transaction(pool,client=>resolveFontReadiness(client,template.definition,template.fingerprint,refs,
    {document:document.value,input},undefined,{deferFiles:true,preflight,signal}));
  if(!snapshot)return {error:'RENDER_UNAVAILABLE',status:503} as const;
  const pdf=await render({document:document.value,images:{}},signal,snapshot,fontRoot());
  if(!pdf.ok)return {error:'RENDER_UNAVAILABLE',status:503} as const;
  return {bytes:Buffer.from(pdf.value.bytes),warnings:pdf.warnings} as const;
 };
}

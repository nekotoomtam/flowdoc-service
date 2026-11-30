import converter from 'openapi-to-postmanv2';

// Resolve the collection's server variable once so imports work even with a
// stale baseUrl in the user's environment. Leave operation variables intact.
export async function postmanCollection(spec) {
  const result = await new Promise((resolve,reject) =>
    converter.convert({type:'json',data:spec},{},(err,data)=>err?reject(err):resolve(data)));
  if (!result.result) throw Error('OpenAPI conversion failed');
  const collection = result.output[0].data;
  const base = collection.variable?.find(v=>v.key==='baseUrl')?.value;
  function prepare(request) {
    if (request?.url?.host?.join('.')==='{{baseUrl}}' && base && !base.includes('{{')) {
      const url = new URL(base);
      Object.assign(request.url,{protocol:url.protocol.slice(0,-1),host:[url.hostname],
        port:url.port,path:[...url.pathname.split('/').filter(Boolean),...(request.url.path??[])]});
      delete request.url.raw;
    }
    for(const query of request?.url?.query??[]) {
      if(query.key==='workspaceId') {
        query.value='{{workspaceId}}';
        query.disabled=true;
      }
      if(query.key==='include')query.value='statusCounts,categoryCounts';
      if(query.key==='limit'){
        query.value='25';
        query.disabled=false;
      }
      if(['q','categoryId','status','sort','cursor'].includes(query.key))query.disabled=true;
    }
    for(const header of request?.header??[]) {
      // Preserve the published FlowDoc environment variable for this header.
      if(header.key.toLowerCase()==='x-flowdoc-tag') header.value='{{tagId}}';
    }
  }
  function flatten(items) {
    return items.flatMap(item=>{
      if(item.item) return flatten(item.item);
      prepare(item.request);
      for(const example of item.response??[]) prepare(example.originalRequest);
      return [item];
    });
  }
  collection.item=flatten(collection.item);
  return collection;
}

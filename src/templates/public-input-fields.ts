import type {ObjectSchema, TemplateDefinition} from '@flowdoc/core';

interface InputField {
  key:string;
  type:string;
  required:boolean;
  items?:InputField[];
  formats?:{format:string;data:InputField[]}[];
}

// Only project keys a caller can supply. Defaults, formulas, labels, examples
// and document nodes may contain company data and never enter this response.
export function publicInputFields(template:TemplateDefinition) {
  function fields(schema:ObjectSchema):InputField[] {
    const result:InputField[]=[];
    for(const [key,field] of Object.entries(schema.fields)){
      if((field.type==='number' && field.formula) || (field.type==='string' && field.computed)) continue;
      const input:InputField={key,type:field.type,required:field.required===true};
      if(field.type==='array') input.items=fields(field.items);
      if(field.type==='area') input.formats=Object.values(template.areaFormats??{})
        .filter(format=>format.ownerAreaId===field.areaId)
        .map(format=>({format:format.key,data:fields(format.inputSchema)}));
      result.push(input);
    }
    return result;
  }
  return {data:fields(template.globalSchema),sections:template.sections.map(section=>({
    sectionKey:section.sectionKey,data:fields(section.inputSchema),
    ...(section.header?{header:fields(section.header.inputSchema)}:{}),
    ...(section.footer?{footer:fields(section.footer.inputSchema)}:{})
  }))};
}

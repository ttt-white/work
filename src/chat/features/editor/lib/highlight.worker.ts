import { highlight } from './highlight-engine';
type Request = {id:number;code:string;language:string};
if (typeof document === 'undefined') {
  self.onmessage = ({data}:MessageEvent<Request>)=>{
    const {id,code,language}=data;
    void highlight(code,language).then(html=>self.postMessage({id,html}),()=>self.postMessage({id,html:null}));
  };
}

export { highlight };

// Windows WebView2 smoke test. Requires Node 22+ and the packaged Rust app.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readdir, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const dir=resolve(process.argv[2] || 'dist/Cipher-Rust');
const files=await readdir(dir,{recursive:true});
assert(!files.some(name=>/python|CipherRuntime|\.py[cd]?$/i.test(name)));
const root=await mkdtemp(join(tmpdir(),'cipher-native-'));
function exerciseCLI(){
    const run=(...args)=>JSON.parse(execFileSync(join(dir,'cipher-cli.exe'),args,{cwd:root,encoding:'utf8',windowsHide:true}));
    assert.equal(run('synthetic','--rows','25','--outdir','data/raw').rows,25);
    assert.equal(run('profile')[0].row_count,25);
    assert.deepEqual(run('schema').amount,['sample']);
    assert.deepEqual(run('risks'),[]);
    assert.equal(run('audit').profile[0].columns.length,3);
    assert.equal(run('clean').tables[0].rows,25);
    assert(run('validate').ok);
    assert.equal(run('dict')[0].columns[0].name,'id');
    const first=run('pipeline','--notes','Desktop test');
    const next=run('pipeline');
    assert.equal(run('versions').length,2);
    assert.equal(run('versions','--diff',first.version_id,next.version_id)[0].changed,false);
    assert.equal(run('ask','--stub','--snapshot',first.version_id,'count rows').records[0].row_count,25);
    const repl=execFileSync(join(dir,'cipher-cli.exe'),['ask','--repl','--stub'],{
        cwd:root,encoding:'utf8',windowsHide:true,input:'count by region\ntop 1\n\n'
    });
    assert.equal(JSON.parse(repl.trim().split('\n')[1]).records.length,1);
    console.log('All eleven CLI commands and interactive follow-up passed');
}
const accountTest=!!process.env.CIPHER_TEST_PG_DSN;
const email=randomUUID()+'@example.test';
const password=randomUUID();
if(accountTest){
    const workspace_id=randomUUID().replaceAll('-','');
    const old=join(root,'Cipher','workspaces',workspace_id);
    await mkdir(old,{recursive:true});
    await writeFile(join(root,'Cipher','postgres-auth.json'),JSON.stringify({
        dsn:process.env.CIPHER_TEST_PG_DSN,workspace_id,workspace_email:email,workspace_key:randomUUID()
    }));
    await writeFile(join(old,'workspace.json'),JSON.stringify({
        version:1,preferences:{display_name:'Existing workspace'},dataset:{source_paths:['data/sample_datasets/education_students.csv']}
    }));
}
const server=createServer().listen(0,'127.0.0.1');
await once(server,'listening');
const {port}=server.address();
await new Promise(resolve=>server.close(resolve));
const requests=[];
const live=process.env.CIPHER_TEST_LIVE_OLLAMA==='1';
const model=live ? null : createHttpServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    requests.push(JSON.parse(body));
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({message:{content:JSON.stringify({metrics:['sum_amount'],where:{region:['West']}})},eval_count:7,prompt_eval_count:4}));
}).listen(0,'127.0.0.1');
if(model) await once(model,'listening');
const artifactToken=randomUUID();
const remoteRun='4b54be218e5b41a5809565ea44fa4341';
const artifactCalls=[];
// Self-contained ONNX graph with dynamic [rows, 1] float32 input and y = 2*x.
const wire=(n,value)=>Buffer.from([n*8,value]);
const field=(n,data)=>{
    const bytes=Buffer.from(data);
    assert(bytes.length<128);
    return Buffer.concat([Buffer.from([n*8+2,bytes.length]),bytes]);
};
const fields=(...values)=>Buffer.concat(values);
const axis=(name)=>field(1,field(2,name));
const info=(name)=>fields(field(1,name),field(2,field(1,fields(wire(1,1),field(2,fields(axis('rows'),field(1,wire(1,1))))))));
const multiply=fields(field(1,'features'),field(1,'scale'),field(2,'prediction'),field(4,'Mul'));
const scale=fields(wire(2,1),Buffer.from([37,0,0,0,64]),field(8,'scale'));
const graph=fields(field(1,multiply),field(2,'double'),field(5,scale),field(11,info('features')),field(12,info('prediction')));
const modelBytes=fields(wire(1,8),field(7,graph),field(8,wire(2,13)));
const manifest=JSON.stringify({flavors:{
    onnx:{data:'model.onnx',input_columns:['amount']},
    python_function:{loader_module:'mlflow.onnx',data:'model.onnx'}
}});
const uploadedArtifacts=new Map();
const remote=createHttpServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(req.headers.authorization!=='Bearer '+artifactToken){ res.writeHead(401).end(); return; }
    artifactCalls.push(url.pathname);
    if(url.pathname.startsWith('/api/2.0/mlflow-artifacts/artifacts/0/'+remoteRun+'/artifacts/cipher-models/')){
        if(req.method==='PUT'){
            const chunks=[];
            for await(const chunk of req) chunks.push(chunk);
            uploadedArtifacts.set(url.pathname,Buffer.concat(chunks));
            res.end('{}');
        }else if(uploadedArtifacts.has(url.pathname)){
            res.end(uploadedArtifacts.get(url.pathname));
        }else{
            res.writeHead(404).end();
        }
        return;
    }
    const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    const artifact='mlflow-artifacts:/0/'+remoteRun+'/artifacts';
    switch(url.pathname){
        case '/api/2.0/mlflow/runs/get':
            if(url.searchParams.get('run_id')===remoteRun){json({run:{info:{artifact_uri:artifact}}});return;}
            break;
        case '/api/2.0/mlflow/artifacts/list':
            json({files:[{path:'model',is_dir:true}]});return;
        case '/api/2.0/mlflow/registered-models/alias':
            if(url.searchParams.get('alias')==='champion'){json({model_version:{version:'2'}});return;}
            break;
        case '/api/2.0/mlflow/model-versions/get-download-uri':
            if(url.searchParams.get('version')==='2'){json({artifact_uri:artifact+'/model'});return;}
            break;
        case '/api/2.0/mlflow-artifacts/artifacts/0/'+remoteRun+'/artifacts/model/MLmodel':
            res.end(manifest);return;
        case '/api/2.0/mlflow-artifacts/artifacts/0/'+remoteRun+'/artifacts/model/model.onnx':
            res.end(modelBytes);return;
        case '/api/2.0/mlflow-artifacts/artifacts/0/'+remoteRun+'/artifacts/python-only/MLmodel':
            json({flavors:{python_function:{loader_module:'mlflow.sklearn',data:'model.pkl'}}});return;
    }
    res.writeHead(404).end();
}).listen(0,'127.0.0.1');
await once(remote,'listening');
const modelRoot=join(root,'exports');
await mkdir(join(modelRoot,'doubler'),{recursive:true});
await writeFile(join(modelRoot,'doubler','MLmodel'),manifest);
await writeFile(join(modelRoot,'doubler','model.onnx'),modelBytes);
const app=spawn(join(dir,'Cipher.exe'),[],{windowsHide:true,env:{
    ...process.env, LOCALAPPDATA:root, WEBVIEW2_USER_DATA_FOLDER:join(root,'webview'),
    DTP_AGENT_PROVIDER:'ollama',OLLAMA_HOST:live ? process.env.OLLAMA_HOST : 'http://127.0.0.1:'+model.address().port,
    CIPHER_MLFLOW_URL:'http://127.0.0.1:'+remote.address().port,
    CIPHER_MLFLOW_TOKEN:artifactToken,
    CIPHER_MLFLOW_MODEL_ROOT:modelRoot,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port
}});
const stopped=once(app,'exit');
const pending=new Map(), errors=[];
let ws,sequence=0;
async function until(fn,label){
    const start=Date.now();
    do {
        if(app.exitCode!==null)throw Error('Application exited during '+label);
        const value=await fn();
        if(value)return value;
        await wait(100);
    }while(Date.now()-start<30000);
    throw Error('Timed out during '+label);
}
function send(method,params={}){
    const id=++sequence;
    return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('No response to '+method)),45000);
        pending.set(id,message=>{
            clearTimeout(timer);
            if(message.error)reject(Error(message.error.message));
            else resolve(message.result);
        });
        ws.send(JSON.stringify({id,method,params}));
    });
}
async function evaluate(expression){
    const response=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description||response.exceptionDetails.text);
    return response.result.value;
}
async function exercise(liveModel, liveH2o, remoteRun){
    const $=s=>document.querySelector(s);
    async function check(predicate,label){
        for(let i=0;i<150;i++){
            if(predicate())return;
            await new Promise(r=>setTimeout(r,100));
        }
        throw Error('Failed '+label);
    }
    async function api(path,body,method=body?'POST':'GET'){
        const r=await fetch('/api/'+path,{method,...(body instanceof FormData?{body}:body?{
            body:JSON.stringify(body),headers:{'Content-Type':'application/json'}
        }:{})});
        if(!r.ok)throw Error(path+' '+(await r.text()).slice(0,200));
        return r.json();
    }
    async function complete(job){
        if(job.status!=='running'||!job.can_cancel)throw Error('Expected an asynchronous job');
        for(let i=0;i<100;i++){
            const status=await api('jobs/'+job.id);
            if(status.status==='completed')return status.result;
            if(status.status!=='running')throw Error(status.detail);
            await new Promise(r=>setTimeout(r,50));
        }
        throw Error('Job timeout');
    }
    const maximize=$('[data-desktop-command="maximize"]');
    for(const label of ['Restore window','Maximize']){
        maximize.click();
        await check(()=>maximize.ariaLabel===label,label);
    }
    const input=$('#home-prompt-input');
    input.value='how many females are there in dataset education_students';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    $('#home-prompt-form').requestSubmit();
    await check(()=>document.body.innerText.includes('208 records match'),'chat answer');
    $('#tab-datasets').click();
    await check(()=>$('#data-results').innerText.includes('school'),'dataset');
    $('#tab-pipelines').click();
    await check(()=>$('.flow-node') && !$('.flow').inert,'pipeline canvas');
    if ($('.flow-stage').clientHeight<160 || $('.flow aside').getBoundingClientRect().left <= $('.flow-stage').getBoundingClientRect().left) throw Error('Canvas geometry');
    $('[data-tool-op="clean"]').click();
    $('#flow-library').click();
    $('[data-tool-op="profile"]').click();
    $('.flow-tools [data-cmd="undo"]').click();
    if(document.querySelectorAll('.flow-node').length!==2)throw Error('Undo pipeline');
    $('.flow-tools [data-cmd="redo"]').click();
    $('#flow-title').value='Canvas test';
    $('#flow-save').click();
    await check(()=>$('#flow-open').value && !$('.flow').inert,'canvas save');
    const savedId=$('#flow-open').value;
    $('#flow-new').click();
    await check(()=>!$('.flow').inert && !$('#flow-open').value,'clear design');
    $('#flow-open').value=savedId;
    $('#flow-open').dispatchEvent(new Event('change'));
    await check(()=>document.querySelectorAll('.flow-node').length===3 && !$('.flow').inert,'restore design');
    $('#flow-run').click();
    await check(()=>$('.flow-result tbody tr') && !$('.flow').inert,'run canvas');
    $('#flow-close').click();
    $('.flow-add[data-after="0"]').click();
    $('[data-tool-op="filter"]').click();
    for (const [field,value] of [['column','sex'],['value','F']]) {
        const input=$('.flow-fields [name='+field+']');
        input.value=value;
        input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    $('#flow-preview').click();
    await check(()=>$('.flow dialog').open && !$('.flow').inert,'run to selected filter');
    if(!$('.flow-result').innerText.includes('208 result rows'))throw Error('Incorrect filter output');
    $('#flow-close').click();
    $('#tab-studio').click();
    await check(()=>$('[data-studio="sql"]'),'Studio');
    $('[data-studio="sql"]').click();
    const sql='#native-studio-sql ';
    await check(()=>$(sql+'textarea'),'SQL input');
    $(sql+'textarea').value='SELECT COUNT(*) AS customers FROM Customers';
    await check(()=>!$(sql+'button.submit').disabled,'SQL ready');
    $(sql+'button.submit').click();
    await check(()=>$(sql+'.results').innerText.includes('93'),'Northwind SQL');
    for(const [view,question] of [['explore','Show the pattern of missing values.'],['pipelines','Clean and describe the data'],['data','count rows']]){
        const output=await complete(await api('jobs/studio',{view,question,use_active:true}));
        if(!output.table.data.length)throw Error(view+' empty');
    }
    const form=new FormData();
    form.append('files',new File(['region,amount,cost\nEast,3,4\nWest,8,9\nEast,6,7\n'],'sample.csv'));
    const aborted=await api('jobs/import',form);
    const cancelled=await api('jobs/'+aborted.id,null,'DELETE');
    if(cancelled.status!=='cancelled'||(await api('status')).row_count!==395)throw Error('Cancellation');
    await complete(await api('jobs/import',form));
    const r=await api('ask',{question:'total amount by region'});
    if(r.records[0].sum_amount!==9)throw Error('Grouped total');
    const runStudio=async question=>complete(await api('jobs/studio',{view:'data',use_active:true,question}));
    const remoteFiles=await runStudio('mlflow artifacts '+remoteRun);
    if(remoteFiles.table.data[0][0]!=='model')throw Error('Remote artifact listing');
    const remoteScores=await runStudio('mlflow predict remote-models:/doubler@champion');
    if(remoteScores.table.data.map(row=>row[1]).join(',')!=='6,16,12')throw Error('Remote ONNX scores');
    const imported=await runStudio('mlflow import remote-runs:/'+remoteRun+'/model');
    const scoring=await runStudio('mlflow predict runs:/'+imported.run.run_id+'/model');
    if(JSON.stringify(scoring.table)!==JSON.stringify(remoteScores.table))throw Error('Local ONNX scores');
    const importedFile=await runStudio('mlflow import local-model:/doubler');
    const diskScores=await runStudio('mlflow predict runs:/'+importedFile.run.run_id+'/model');
    if(JSON.stringify(diskScores.table)!==JSON.stringify(remoteScores.table))throw Error('Local ONNX export import');
    const published=await runStudio('mlflow publish '+imported.run.run_id+' '+remoteRun);
    const roundTrip=await runStudio('mlflow predict '+published.model_uri);
    if(JSON.stringify(scoring.table)!==JSON.stringify(roundTrip.table))throw Error('Published ONNX scores');
    let rejected=false;
    try { await runStudio('mlflow predict remote-runs:/'+remoteRun+'/python-only'); }
    catch(error) { rejected=error.message.includes('no supported portable flavor'); }
    if(!rejected)throw Error('Expected an actionable Python-only artifact error');
    const transformed=await complete(await api('jobs/studio',{view:'pipelines',use_active:true,
        actions:[{op:'sql',query:'SELECT region, amount * 2 AS score FROM active_table ORDER BY amount'}]}));
    if(transformed.table.data.map(row=>row[1]).join(',')!=='6,12,16'||transformed.lineage[0].rows_after!==3)throw Error('Native SQL workflow lineage');
    if(liveModel){
        const result=await complete(await api('jobs/studio',{view:'data',use_active:true,
            provider:'Ollama',model:liveModel,question:'workflow Sort by amount in ascending order, then make a scatter chart with amount as x and cost as y.'}));
        if(result.planner?.model!==liveModel||result.chart?.data?.[0]?.x?.join(',')!=='3,6,8')throw Error('Live Studio workflow: '+JSON.stringify(result));
        if((await api('token-quota')).used<=0)throw Error('Live quota');
        const project=await api('studio/projects',{action:'save',name:'Ollama test workflow',table:result.input_table,actions:result.actions});
        const replay=await complete(await api('jobs/studio-project',{action:'run',id:project.id}));
        if(replay.chart?.data?.[0]?.x?.join(',')!=='3,6,8')throw Error('Stored workflow replay');
    }else{
        const prior=await api('ask',{question:'What did the attached region spend?',reference_files:[{name:'note.txt',text:'Use West'}],reference_chats:[r.conversation_id]});
        if(prior.records[0].sum_amount!==8||(await api('token-quota')).used!==11)throw Error('Model or quota');
        const history=await api('sessions');
        if(JSON.stringify(history).includes('Use West'))throw Error('Private retry data exposed');
        await api('sessions/'+prior.id+'/feedback',{rating:'positive'},'PATCH');
        const retried=await api('sessions/'+prior.id+'/retry',{});
        if(retried.records[0].sum_amount!==8)throw Error('Retry');
    }
    const saved=await api('analyses',{name:'Totals',answer_id:r.id});
    const report=await api('analyses/'+saved.id+'/refresh',{});
    if(report.changes.length!==2)throw Error('Saved analysis');
    const average=await api('ask',{question:'average amount by region'});
    if(average.tiles[0].value!=='$5.67')throw Error('Weighted average');
    const run=await complete(await api('jobs/pipeline',{}));
    const restored=await api('snapshots/'+run.snapshot_id+'/open',{});
    if(restored.row_count!==3)throw Error('Snapshot replay');
    const bad=new FormData();
    bad.append('files',new File(['key,empty\nA,\nB,\n'],'invalid.csv'));
    await complete(await api('jobs/import',bad));
    const blocked=await complete(await api('jobs/pipeline',{}));
    if(blocked.ok!==false||blocked.version_id!==null)throw Error('Validation did not block snapshot');
    if(liveH2o){
        const training=new FormData();
        const rows=Array.from({length:80},(_,i)=>`${i+1},${(i+1)*3+5}\n`).join('');
        training.append('files',new File(['x,y\n',rows],'training.csv'));
        await complete(await api('jobs/import',training));
        const trained=await complete(await api('jobs/studio',{view:'data',use_active:true,
            automl:{target:'y',include_algos:['GLM'],nfolds:3,max_models:1,max_seconds:30}}));
        if(!trained.model||trained.total!==1)throw Error('H2O leaderboard');
        const score=await complete(await api('jobs/studio',{view:'data',use_active:true,question:'h2o predict '+trained.model}));
        if(score.total!==80||score.table.data.length!==80)throw Error('H2O scores');
        const runs=await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow runs'}));
        if(runs.table.data[0][2]!==trained.model)throw Error('MLflow model history');
        const register=await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow register '+trained.run.run_id+' regression'}));
        if(register.version.version!==1)throw Error('MLflow registration');
        await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow alias regression 1 champion'}));
        await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow stage regression 1 Production'}));
        const registry=await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow models'}));
        if(registry.table.data[0][3]!=='champion')throw Error('MLflow registry alias');
        const deployed=await complete(await api('jobs/studio',{view:'data',use_active:true,question:'mlflow predict models:/regression@champion'}));
        if(deployed.total!==80||deployed.run_id!==trained.run.run_id)throw Error('MLflow version scoring');
    }
    return liveModel
        ? 'Desktop smoke passed with actual Ollama and token accounting'+(liveH2o?', H2O training and scoring, and MLflow history':'')
        : 'Desktop smoke passed with mock Ollama, quota and retry';
}
try {
    exerciseCLI();
    const target=await until(async()=>{
        try{
            const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
            return pages.find(p=>p.type==='page'&&p.url.startsWith('http://127.0.0.1:'));
        }catch{return null;}
    },'WebView2 startup');
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await once(ws,'open');
    ws.onmessage=({data})=>{
        const message=JSON.parse(data);
        if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text);
        pending.get(message.id)?.(message);
        pending.delete(message.id);
    };
    await send('Runtime.enable');
    if(accountTest){
        await until(()=>evaluate("document.querySelector('#account-sign-in')?.hidden===false"),'login page');
        await evaluate(`document.querySelector('[data-email-mode=signup]').click();
            document.querySelector('#account-email').value=${JSON.stringify(email)};
            document.querySelector('#account-password').value=${JSON.stringify(password)};
            document.querySelector('#account-remember').checked=true;
            document.querySelector('#account-email-form').requestSubmit();`);
        await until(()=>evaluate("document.querySelector('#account-sign-in')?.hidden && document.querySelector('#profile-display-name')?.value==='Existing workspace'").catch(()=>false),'signup and workspace claim');
        console.log('PostgreSQL desktop signup and existing workspace claim passed');
    }
    await until(()=>evaluate("document.querySelector('#profile-display-name')?.disabled===false"),'UI load');
    await evaluate("document.querySelector('#tab-pipelines').click()");
    await until(()=>evaluate("document.querySelector('.flow-node') && !document.querySelector('.flow').inert"),'designer ready');
    await wait(300);
    const point=await evaluate("(()=>{const r=document.querySelector('.flow-node').getBoundingClientRect();return {x:r.left+40,y:r.top+40}})()");
    const mouse=(type,x,y,buttons)=>send('Input.dispatchMouseEvent',{type,x,y,buttons,button:'left',clickCount:1});
    await mouse('mousePressed',point.x,point.y,1);
    await mouse('mouseMoved',point.x-60,point.y+70,1);
    await mouse('mouseReleased',point.x-60,point.y+70,0);
    assert.equal(await evaluate("document.querySelector('.flow-node').style.top"),'70px');
    await evaluate("document.querySelector('[data-cmd=in]').click()");
    assert.equal(await evaluate("document.querySelector('[data-cmd=reset]').innerText"),'120%');
    await evaluate("document.querySelector('[data-tool-op=clean]').click();document.querySelector('#flow-library').click();document.querySelector('[data-tool-op=profile]').click();document.querySelector('#flow-library').click()");
    await wait(250);
    if(process.env.CIPHER_CANVAS_SCREENSHOT) await writeFile(process.env.CIPHER_CANVAS_SCREENSHOT,Buffer.from((await send('Page.captureScreenshot')).data,'base64'));
    await evaluate("document.querySelector('#flow-save').click()");
    await until(()=>evaluate("document.querySelector('#flow-open').value && !document.querySelector('.flow').inert"),'layout saved');
    await evaluate("document.querySelector('#flow-new').click()");
    await evaluate("const menu=document.querySelector('#flow-open');menu.selectedIndex=1;menu.dispatchEvent(new Event('change'))");
    await until(()=>evaluate("document.querySelector('.flow-node').style.top==='70px'"),'layout restored');
    await evaluate("document.querySelector('#flow-new').click();document.querySelector('#tab-home').click()");
    console.log('Canvas drag, zoom and saved positions passed');
    console.log(await evaluate('('+exercise.toString()+')('+JSON.stringify(live ? process.env.OLLAMA_MODEL : null)+','+Boolean(process.env.CIPHER_TEST_LIVE_H2O)+','+JSON.stringify(remoteRun)+')'));
    assert.equal(artifactCalls.filter(p=>p.endsWith('/model/model.onnx')).length,2);
    assert.equal(uploadedArtifacts.size,2);
    assert(!artifactCalls.some(p=>p.endsWith('.pkl')));
    console.log('Authenticated remote artifact listing, version lookup, import, publish, ONNX scoring and SQL replay passed');
    assert.equal(requests.length,live ? 0 : 2);
    for(const request of requests){
        const prompt=JSON.parse(request.messages[1].content);
        assert.equal(prompt.references[0].text,'Use West');
        assert(prompt.history.some(turn=>turn.question==='total amount by region'));
    }
    assert.deepEqual(errors,[]);
    if(accountTest){
        const loggedOut=await evaluate("(async()=>{await fetch('/api/auth/logout',{method:'POST'});return !(await fetch('/api/status')).ok;})()");
        assert(loggedOut);
        console.log('Logout and account isolation passed');
    }
    await evaluate("setTimeout(()=>document.querySelector('[data-desktop-command=close]').click(),100)");
    for(let i=0;i<150 && app.exitCode===null;i++)await wait(100);
    assert.equal(app.exitCode,0,'Expected a clean shutdown');
}finally{
    model?.close();
    remote.close();
    ws?.close();
    if(app.exitCode===null)app.kill();
    await stopped;
    await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:250});
}

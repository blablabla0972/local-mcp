import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { childEnvironment } from '../core/config.js';
import { okResult } from '../core/protocol.js';

const exec = promisify(execFile);
const sessionKeys = ['XDG_RUNTIME_DIR','WAYLAND_DISPLAY','HYPRLAND_INSTANCE_SIGNATURE','DISPLAY','DBUS_SESSION_BUS_ADDRESS','XDG_SESSION_TYPE','XDG_CURRENT_DESKTOP'];
export const useHyprland = () => process.platform === 'linux' && process.env.LOCALMCP_HYPRLAND_TOOLS === '1';
export async function hyprlandEnvironment() {
  const env = childEnvironment();
  try {
    const { stdout } = await exec('systemctl', ['--user','show-environment'], { env, windowsHide: true, timeout: 3000 });
    for (const line of stdout.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0 && sessionKeys.includes(line.slice(0,i))) env[line.slice(0,i)] = line.slice(i+1);
    }
  } catch { /* The current process may already be in the desktop session. */ }
  if (!env.WAYLAND_DISPLAY || !env.XDG_RUNTIME_DIR) throw new Error('No active Wayland session. Sign in to Hyprland first.');
  return env;
}
async function command(file, args, env) {
  return (await exec(file,args,{env,windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout;
}
async function query(name,env) {
  return JSON.parse(await command('hyprctl',['-j',name],env));
}
const result = value => okResult(JSON.stringify(value),value);
const tools = [
  {name:'bring_to_front',description:'Focus an existing Hyprland window by address.',inputSchema:{type:'object',additionalProperties:false,required:['address'],properties:{address:{type:'string'}}}},
  {name:'type_text',description:'Type text into the explicitly identified currently focused window.',inputSchema:{type:'object',additionalProperties:false,required:['address','text'],properties:{address:{type:'string'},text:{type:'string'}}}},
  {name:'press_key',description:'Press one XKB key in the explicitly identified currently focused window.',inputSchema:{type:'object',additionalProperties:false,required:['address','key'],properties:{address:{type:'string'},key:{type:'string'}}}},
];
function address(value) {
  if(typeof value!=='string'||!/^0x[0-9a-f]+$/i.test(value)||/^0x0+$/i.test(value)) throw new Error('A valid Hyprland window address is required.');
  return value;
}
export async function inspectHyprland(action,args) {
  if(action==='list_tools')return result({backend:'hyprland',count:tools.length,allowedActTools:tools.map(x=>x.name),tools});
  if(action==='describe'){
    const tool=tools.find(x=>x.name===(args.tool||args.name));
    if(!tool)throw new Error('Unsupported Hyprland action. Use list_tools.');
    return result({...tool,allowedInDesktopAct:true});
  }
  const env=await hyprlandEnvironment();
  if(action==='list_windows')return result({windows:await query('clients',env)});
  if(action==='list_apps'){
    const windows=await query('clients',env);
    return result({apps:[...new Set(windows.map(x=>x.class).filter(Boolean))]});
  }
  if(action==='window_state'){
    const target=address(args.address||args.windowAddress||(await query('activewindow',env)).address);
    const window=(await query('clients',env)).find(x=>x.address===target);
    if(!window)throw new Error('Window not found.');
    return result({window});
  }
  if(action==='desktop_state'){
    const [windows,monitors,workspaces,activeWindow]=await Promise.all(['clients','monitors','workspaces','activewindow'].map(n=>query(n,env)));
    return result({backend:'hyprland',windows,monitors,workspaces,activeWindow});
  }
  if(action==='check_permissions'){
    await query('monitors',env);
    return result({backend:'hyprland',wayland:true,windowInspection:true,focusedKeyboardInput:true,accessibilityTree:false,backgroundInput:false});
  }
  throw new Error('Unsupported Hyprland inspection.');
}
export async function actHyprland(tool,args) {
  if(!tools.some(x=>x.name===tool))throw new Error('Unsupported Hyprland action. Use desktop_inspect list_tools.');
  const env=await hyprlandEnvironment();
  const target=address(args.address||args.windowAddress);
  const active=await query('activewindow',env);
  if(tool==='bring_to_front'){
    if(active.address!==target){
      if(!(await query('clients',env)).some(x=>x.address===target))throw new Error('Window not found.');
      await command('hyprctl',['dispatch','focuswindow','address:'+target],env);
      if((await query('activewindow',env)).address!==target)throw new Error('Window was not focused.');
    }
  }else{
    if(active.address!==target)throw new Error('Target is not the currently focused window; input was not sent.');
    if(tool==='type_text'){
      if(typeof args.text!=='string'||args.text.length>10000||args.text.includes('\0'))throw new Error('Invalid text.');
      await command('wtype',['--',args.text],env);
    }else{
      if(typeof args.key!=='string'||!/^[A-Za-z0-9_]+$/.test(args.key))throw new Error('Invalid XKB key.');
      await command('wtype',['-k',args.key],env);
    }
  }
  return result({ok:true,tool,address:target});
}

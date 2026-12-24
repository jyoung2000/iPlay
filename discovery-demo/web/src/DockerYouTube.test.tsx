// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DockerYouTubeAccount, DockerYouTubeAdmin } from './DockerYouTube';
import { YouTubeSignIn } from './YouTubeSignIn';

const { hubRequest } = vi.hoisted(() => ({hubRequest:vi.fn()}));
vi.mock('./engine/downloads', () => ({hubRequest}));

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AirwaveNative', {docker:true});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  hubRequest.mockReset();
});

async function openCredentials() {
  render(<DockerYouTubeAdmin/>);
  expect(hubRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('YouTube metadata (optional)'));
  await screen.findByRole('status');
  expect(hubRequest).toHaveBeenCalledWith('admin',{action:'youtube'});
}

it('uses masked write-only fields, accepts keys independently and never sends empty fields on save', async () => {
  hubRequest.mockResolvedValue({key:false,oauth:true,clientSecret:'ignored-response-value'});
  await openCredentials();
  expect(screen.getByText(location.origin + '/hub/youtube/return')).toBeTruthy();
  const inputs = ['API key','Client ID','Client secret'].map(name => screen.getByLabelText(name) as HTMLInputElement);
  expect(inputs.every(input => input.type === 'password' && input.value === '')).toBe(true);
  expect(document.body.innerHTML).not.toContain('ignored-response-value');
  hubRequest.mockResolvedValue({key:true,oauth:true});
  fireEvent.change(inputs[0]!,{target:{value:' example-key '}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  await screen.findByText(/API key saved/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:'example-key'});
  expect(inputs[0]?.value).toBe('');
  fireEvent.change(inputs[1]!,{target:{value:'example-id'}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  expect(screen.getByRole('alert').textContent).toContain('Enter both');
  expect(hubRequest).toHaveBeenCalledTimes(2);
  fireEvent.change(inputs[2]!,{target:{value:'example-secret'}});
  vi.stubGlobal('confirm',vi.fn().mockReturnValueOnce(false).mockReturnValue(true));
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  expect(hubRequest).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Save credentials'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',clientId:'example-id',clientSecret:'example-secret'});
  expect(inputs.every(input => input.value === '')).toBe(true);
});

it('requires confirmation for clearing credentials and keeps the other integration intact', async () => {
  hubRequest.mockResolvedValue({key:true,oauth:true});
  await openCredentials();
  vi.stubGlobal('confirm',vi.fn().mockReturnValueOnce(false).mockReturnValue(true));
  fireEvent.click(screen.getByRole('button',{name:'Remove API key'}));
  expect(hubRequest).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Remove API key'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:''});
  await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Remove OAuth client'})) });
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',clientId:'',clientSecret:''});
});

it('keeps connection actions hidden if OAuth is unavailable, and makes no request outside secure Docker', async () => {
  hubRequest.mockResolvedValue({enabled:false,connected:false});
  await act(async () => { render(<DockerYouTubeAccount/>) });
  expect(screen.queryByRole('button')).toBeNull();
  expect(hubRequest).toHaveBeenCalledWith('youtube',{action:'status'});
  cleanup();
  hubRequest.mockClear();
  vi.stubGlobal('AirwaveNative',{});
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  expect(screen.queryByText('YouTube metadata (optional)')).toBeNull();
  cleanup();
  vi.stubGlobal('AirwaveNative',{docker:true});
  vi.stubGlobal('isSecureContext',false);
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  expect(hubRequest).not.toHaveBeenCalled();
});

it('uses same-tab Google consent when popups are blocked and never echoes the response or authorization URL on failure', async () => {
  vi.spyOn(window,'open').mockReturnValue(null);
  const assign = vi.spyOn(window.location,'assign').mockImplementation(() => {});
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=example';
  hubRequest.mockResolvedValueOnce({enabled:true,connected:false})
    .mockResolvedValueOnce({url:'https://accounts.google.com.invalid/o/oauth2/v2/auth?state=example'})
    .mockResolvedValueOnce({url});
  render(<DockerYouTubeAccount/>);
  const button = await screen.findByRole('button',{name:'Connect YouTube'});
  fireEvent.click(button);
  await screen.findByRole('alert');
  expect(assign).not.toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain('state=example');
  await act(async () => { fireEvent.click(button) });
  expect(assign).toHaveBeenCalledWith(url);
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'connect'});
});

it('routes the actual Docker Settings button to account OAuth, opens before the request and confirms through Docker',async()=>{
  vi.stubGlobal('AirwaveNative',{docker:true,account:true});
  const popup={opener:window,closed:false,document:{title:'',body:{textContent:''}},location:{replace:vi.fn()},close:vi.fn()};
  const open=vi.spyOn(window,'open').mockReturnValue(popup as unknown as Window);
  const url='https://accounts.google.com/o/oauth2/v2/auth?state=fixture';
  hubRequest.mockResolvedValueOnce({viewer:false}).mockResolvedValueOnce({enabled:true,connected:false})
    .mockImplementationOnce(async()=>{
      expect(open).toHaveBeenCalledOnce();
      expect(popup.opener).toBeNull();
      return {url};
    }).mockResolvedValueOnce({enabled:true,connected:true});
  const preference=vi.fn();
  render(<YouTubeSignIn onPreferExplicit={preference}/>);
  const connect=await screen.findByRole('button',{name:'Connect YouTube'});
  expect(screen.queryByText(/exported cookies/)).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(preference).toHaveBeenCalledWith(true);
  fireEvent.click(connect);
  await screen.findByText(/Finish signing in/);
  expect(popup.location.replace).toHaveBeenCalledWith(url);
  expect(document.body.innerHTML).not.toContain('state=fixture');
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'connect'});
  await act(async()=>{window.dispatchEvent(new Event('focus'))});
  await screen.findByRole('button',{name:'Disconnect YouTube'});
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'status'});
  expect(popup.close).toHaveBeenCalledOnce();
});

it('explains missing Docker access and setup without exposing native sign-in or cookie controls',async()=>{
  hubRequest.mockResolvedValueOnce({youtubePublic:false});
  const form=render(<YouTubeSignIn/>);
  await screen.findByText(/Sign in to a jPlay account/);
  expect(hubRequest).toHaveBeenCalledWith('info');
  vi.stubGlobal('AirwaveNative',{docker:true,account:true});
  hubRequest.mockResolvedValueOnce({viewer:true});
  form.rerender(<YouTubeSignIn/>);
  await screen.findByText(/library owner/);
  expect(hubRequest).toHaveBeenCalledTimes(2);
  form.unmount();
  hubRequest.mockResolvedValueOnce({viewer:false}).mockResolvedValueOnce({enabled:false,connected:false});
  render(<YouTubeSignIn/>);
  await screen.findByText(/add an OAuth client/);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('lets an admin enable public discovery and disable it later without resending the key', async()=>{
  hubRequest.mockResolvedValueOnce({key:false,oauth:false,publicCatalog:false});
  await openCredentials();
  const toggle=screen.getByRole('checkbox',{name:/public YouTube searches for everyone/});
  const save=screen.getByRole('button',{name:'Save credentials'});
  fireEvent.click(toggle);
  fireEvent.click(save);
  expect(screen.getByRole('alert').textContent).toContain('Enter a YouTube Data API key');
  expect(hubRequest).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('API key'),{target:{value:'test-public-fixture'}});
  hubRequest.mockResolvedValueOnce({key:true,oauth:false,publicCatalog:true});
  fireEvent.click(save);
  await screen.findByText(/Public YouTube search is on/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',apiKey:'test-public-fixture',publicCatalog:true});
  expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
  hubRequest.mockResolvedValueOnce({key:true,oauth:false,publicCatalog:false});
  fireEvent.click(toggle);
  fireEvent.click(save);
  await screen.findByText(/Public YouTube search is off/);
  expect(hubRequest).toHaveBeenLastCalledWith('admin',{action:'youtube',publicCatalog:false});
});

it.each(['guest','viewer','owner'])('shows shared public YouTube discovery to a %s without personal sign-in',async role=>{
  vi.stubGlobal('AirwaveNative',{docker:true,account:role!=='guest'});
  hubRequest.mockResolvedValueOnce({viewer:role==='viewer',youtubePublic:true});
  if(role==='owner')hubRequest.mockResolvedValueOnce({enabled:false,connected:false});
  await act(async()=>{render(<YouTubeSignIn/>)});
  expect(screen.getByText(/Public YouTube search is available without signing in/)).toBeTruthy();
  expect(screen.queryByText(/Sign in to a jPlay account|add an OAuth client|Sign in as the library owner/)).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(hubRequest.mock.calls.map(c=>c[0])).toEqual(role==='owner'?['info','youtube']:['info']);
});

it('disconnects the current account and restores its connect action', async () => {
  hubRequest.mockResolvedValueOnce({enabled:true,connected:true}).mockResolvedValueOnce({enabled:true,connected:false});
  render(<DockerYouTubeAccount/>);
  fireEvent.click(await screen.findByRole('button',{name:'Disconnect YouTube'}));
  await screen.findByRole('button',{name:'Connect YouTube'});
  expect(hubRequest).toHaveBeenLastCalledWith('youtube',{action:'disconnect'});
});

it('updates an open profile after saving OAuth credentials and never redisplays them on reopen',async()=>{
  let configured=false;
  hubRequest.mockImplementation(async (route,body)=>{
    if(route==='admin'){
      if(body.clientId && body.clientSecret)configured=true;
      return {key:false,oauth:configured};
    }
    return {enabled:configured,connected:false};
  });
  render(<><DockerYouTubeAdmin/><DockerYouTubeAccount/></>);
  const open=screen.getByText('YouTube metadata (optional)');
  fireEvent.click(open);
  await screen.findByRole('status');
  expect(screen.queryByRole('button',{name:'Connect YouTube'})).toBeNull();
  fireEvent.change(screen.getByLabelText('Client ID'),{target:{value:'fixture.apps.googleusercontent.com'}});
  fireEvent.change(screen.getByLabelText('Client secret'),{target:{value:'fixture-only'}});
  fireEvent.click(screen.getByRole('button',{name:'Save credentials'}));
  await screen.findByRole('button',{name:'Connect YouTube'});
  fireEvent.click(open);
  await waitFor(()=>expect(screen.queryByLabelText('Client secret')).toBeNull());
  fireEvent.click(open);
  await screen.findByText(/OAuth client saved/);
  expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
  expect(document.body.innerHTML).not.toContain('fixture-only');
});

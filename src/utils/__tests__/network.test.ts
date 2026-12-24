import axios from 'axios';
import {checkConnectivity, isLocalHost, isValidUrl} from '../network';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('network utilities', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('checkConnectivity', () => {
    it('should return true when network is available', async () => {
      mockedAxios.head.mockResolvedValueOnce({status: 200});

      const result = await checkConnectivity();

      expect(result).toBe(true);
      expect(mockedAxios.head).toHaveBeenCalledWith('https://www.google.com', {
        timeout: 5000,
      });
    });

    it('should return false when network is unavailable', async () => {
      mockedAxios.head.mockRejectedValueOnce(new Error('Network error'));

      const result = await checkConnectivity();

      expect(result).toBe(false);
    });

    it('should use custom timeout when provided', async () => {
      mockedAxios.head.mockResolvedValueOnce({status: 200});

      await checkConnectivity(3000);

      expect(mockedAxios.head).toHaveBeenCalledWith('https://www.google.com', {
        timeout: 3000,
      });
    });

    it('should return false on timeout', async () => {
      mockedAxios.head.mockRejectedValueOnce({code: 'ECONNABORTED'});

      const result = await checkConnectivity(1000);

      expect(result).toBe(false);
    });
  });

  describe('isValidUrl', () => {
    it.each([
      'http://example.com',
      'https://192.168.1.5:8080/v1',
      'http://localhost:1234',
    ])('accepts %s', url => {
      expect(isValidUrl(url)).toBe(true);
    });

    it.each(['', 'not a url', 'http://', 'http://192.168.0.10:99999'])(
      'rejects %j',
      url => {
        expect(isValidUrl(url)).toBe(false);
      },
    );
  });

  describe('isLocalHost', () => {
    it('treats local addresses as local', () => {
      expect(isLocalHost('http://localhost:1234')).toBe(true);
      expect(isLocalHost('http://192.168.1.5:8080')).toBe(true);
    });

    it('returns false when the URL cannot be parsed', () => {
      expect(isLocalHost('http://192.168.0.10:99999')).toBe(false);
    });
  });
});
